// Item 18z86 driver for pose.js: each <actor> x <frame> in headless Chromium -> <out>/<actor>-<frame>.png.
//   pnpm exec tsx tools/openclinxr/asset-pipeline/skin/minimax-h3/redit/p18z86/pose.ts <glb-dir> <actor,..> <out> <frame;frame;..>
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../../../../../evidence/lib/slotted-playwright.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../../../../../..");
const [GLB_DIR = "", ACTORS = "", OUT_ARG = "", FRAMES = ""] = process.argv.slice(2);
const OUT = path.resolve(OUT_ARG);
const HTML = `<!doctype html><html><body style="margin:0"><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script><script type="module" src="/page.js"></script></body></html>`;

const server = createServer(async (req, res) => {
  const url = decodeURIComponent((req.url ?? "/").split("?")[0] ?? "/");
  let file: string | null = null;
  if (url === "/") { res.setHeader("content-type", "text/html"); res.end(HTML); return; }
  if (url === "/page.js") file = path.join(HERE, "pose.js");
  else if (url.startsWith("/three/")) file = path.join(ROOT, "node_modules", url.slice(1));
  else if (url.startsWith("/glb/")) file = path.join(path.resolve(GLB_DIR), url.slice(5));
  try {
    const body = await readFile(file ?? "");
    if (file?.endsWith(".js")) res.setHeader("content-type", "text/javascript");
    res.end(body);
  } catch {
    res.statusCode = 404; res.end();
  }
});
await new Promise<void>((r) => server.listen(5297, "127.0.0.1", () => r()));
await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
try {
  for (const actor of ACTORS.split(",")) {
    for (const frame of FRAMES.split(";")) {
      const page = await browser.newPage({ viewport: { width: 1600, height: 800 } });
      page.on("pageerror", (e) => console.error("pageerror", e.message));
      await page.goto("http://127.0.0.1:5297/");
      await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true, null, { timeout: 60_000 });
      const r = await page.evaluate(([a, f]) => (window as unknown as { run: (a: string, f: string) => Promise<{ png: string; clips: string[]; used: string | null }> }).run(a as string, f as string), [actor, frame] as const);
      const tag = frame.replace(/[^A-Za-z0-9.@=_-]+/g, "_");
      await writeFile(path.join(OUT, `${actor}-${tag}.png`), Buffer.from(r.png.split(",")[1] ?? "", "base64"));
      console.log(actor, frame, r.used ?? "", r.clips.join(" "));
      await page.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
