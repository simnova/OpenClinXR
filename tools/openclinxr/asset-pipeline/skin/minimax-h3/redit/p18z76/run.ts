// Item 18z76 driver: serves page.js + three 0.184 + the shipped GLBs, runs each actor x rig in headless
// Chromium, writes r/<actor>-<rig>.png, r/<actor>-mask.png and r/results.json.
//   pnpm exec tsx tools/openclinxr/asset-pipeline/skin/minimax-h3/redit/p18z76/run.ts   (from the repo root)
// Optional (18z77): run.ts <glb-dir> <tag,tag,...> <out-dir> [rig,rig,...] loads <glb-dir>/<actor>-<tag>.glb and
// writes <out-dir>/<actor>-<tag>-<rig>.png; the mask pass is per actor (texel classes do not depend on roughness).
// 18z85: a fifth arg <actor,actor,...> replaces the two default actors.
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "../../../../../evidence/lib/slotted-playwright.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../../../../../..");
const [GLB_DIR, TAGS, OUT_ARG, RIG_ARG, ACTOR_ARG] = process.argv.slice(2);
const OUT = OUT_ARG ? path.resolve(OUT_ARG) : path.join(HERE, "r");
const ACTORS = ACTOR_ARG ? ACTOR_ARG.split(",") : ["mpfb-peds-nurse-kevin", "mpfb-family-partner-adult"];
const VARIANTS = TAGS ? TAGS.split(",").map((t) => `-${t}`) : [""];
const RIGS: Array<[string, number | null]> = RIG_ARG ? RIG_ARG.split(",").map((r) => [r, null]) : [
  ["studio-capture", null], ["portrait", null], ["portrait-noenv", null], ["portrait-notone", null],
  ["portrait-env1", null], ["portrait-env1-rough0.1", 0.1],
];
const HTML = `<!doctype html><html><body style="margin:0"><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script><script type="module" src="/page.js"></script></body></html>`;

const server = createServer(async (req, res) => {
  const url = decodeURIComponent((req.url ?? "/").split("?")[0] ?? "/");
  let file: string | null = null;
  if (url === "/") { res.setHeader("content-type", "text/html"); res.end(HTML); return; }
  if (url === "/page.js") file = path.join(HERE, "page.js");
  else if (url.startsWith("/three/")) file = path.join(ROOT, "node_modules", url.slice(1));
  else if (url.startsWith("/glb/")) file = GLB_DIR ? path.join(path.resolve(GLB_DIR), url.slice(5)) : path.join(ROOT, "apps/ui-xr/public/generated-humanoids", url.slice(5));
  try {
    const body = await readFile(file ?? "");
    if (file?.endsWith(".js")) res.setHeader("content-type", "text/javascript");
    res.end(body);
  } catch {
    res.statusCode = 404; res.end();
  }
});
await new Promise<void>((r) => server.listen(5296, "127.0.0.1", () => r()));
await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const results: Record<string, unknown> = {};
try {
  for (const actor of ACTORS.flatMap((a) => VARIANTS.map((v) => a + v))) {
    for (const [rig, rough] of RIGS) {
      const page = await browser.newPage({ viewport: { width: 1600, height: 700 } });
      page.on("pageerror", (e) => console.error("pageerror", e.message));
      await page.goto("http://127.0.0.1:5296/");
      await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true, null, { timeout: 60_000 });
      const r = await page.evaluate(([a, g, ro]) => (window as unknown as { run: (a: string, g: string, r: number | null) => Promise<Record<string, unknown>> }).run(a as string, g as string, ro as number | null), [actor, rig, rough] as const);
      const { png, maskPng, ...rest } = r as { png: string; maskPng: string };
      await writeFile(path.join(OUT, `${actor}-${rig}.png`), Buffer.from(png.split(",")[1] ?? "", "base64"));
      await writeFile(path.join(OUT, `${actor.replace(/-(before|r\d{3})$/, "")}-mask.png`), Buffer.from(maskPng.split(",")[1] ?? "", "base64"));
      results[`${actor}|${rig}`] = rest;
      console.log(actor, rig, JSON.stringify((rest as { stats: unknown }).stats));
      await page.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
await writeFile(path.join(OUT, "results.json"), JSON.stringify(results, null, 1) + "\n");
