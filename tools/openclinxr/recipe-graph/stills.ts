/**
 * Recipe stills: cached PNG thumbnails for GLB nodes.
 *
 * Cache layout: <storeDir>/<sha256 of glb bytes>/<view>.png
 * The renderer writes all canonical views in one Blender call;
 * concurrent requests for the same sha share one render promise.
 *
 * G2-3 views: "front" (person fills the frame), "interior" (room from
 * inside), "face", and "head_three_quarter" (head-framed front
 * three-quarter). When the finished GLB has a strand-hair groom beside it,
 * head_three_quarter is captured in the browser lab with the strands
 * attached (the Blender stills cannot composite a .cxrhair groom); without
 * a groom it falls back to the Blender head still at a three-quarter
 * azimuth. A groom-present capture that fails surfaces as an error and the
 * checklist row says the picture could not be made.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const STILL_VIEWS = [
  "front",
  "side",
  "three_quarter_left",
  "three_quarter_right",
  "interior",
  "face",
  "head_three_quarter",
] as const;
export type StillView = (typeof STILL_VIEWS)[number];

export function isStillView(v: string): v is StillView {
  return (STILL_VIEWS as readonly string[]).includes(v);
}

export type RenderStillFn = (glb: string, outDir: string) => Promise<void>;
export type RenderFaceStillFn = (glb: string, outPath: string, azimuthDeg?: number) => Promise<void>;
export type RenderHeadStillFn = (glb: string, outPath: string) => Promise<void>;

/** Front three-quarter azimuth for head stills (degrees from the face front). */
export const HEAD_THREE_QUARTER_AZIMUTH_DEG = 40;

export const DEFAULT_STILLS_DIR = "/Volumes/files/openclinxr-assets/store/recipe-stills";
const RENDER_RESOLUTION = "384";

function rendererScript(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "factory", "equipment-lane", "render-glb-multiview-pack.py");
}

function faceRendererScript(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "render-face-still.py");
}

function lastLines(text: string, n: number): string {
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-n).join("\n");
}

export class StillRenderError extends Error {
  readonly status = 502;
  readonly stderr: string;
  constructor(stderrTail: string) {
    super(stderrTail.length > 0 ? stderrTail : "still render failed");
    this.name = "StillRenderError";
    this.stderr = stderrTail;
  }
}

function blenderBinary(): string {
  const env = process.env["OPENCLINXR_RECIPE_BLENDER"];
  if (env !== undefined && env.length > 0) return env;
  return "blender";
}

/** Production renderer: one Blender call writes all four views into outDir. */
export function defaultRenderStill(glb: string, outDir: string): Promise<void> {
  const bin = blenderBinary();
  const script = rendererScript();
  const args = [
    "--background",
    "--python",
    script,
    "--",
    "--glb",
    glb,
    "--out-dir",
    outDir,
    "--resolution",
    RENDER_RESOLUTION,
    "--interior",
  ];
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: 300000, maxBuffer: 16 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err !== null) {
        const tail = lastLines(String(stderr ?? ""), 20);
        const detail = tail.length > 0 ? tail : String((err as Error).message ?? err);
        reject(new StillRenderError(detail));
        return;
      }
      resolve();
    });
  });
}

/** Production renderer for the isolated face preview. */
export function defaultRenderFaceStill(glb: string, outPath: string, azimuthDeg = 0): Promise<void> {
  const bin = blenderBinary();
  const args = [
    "--background",
    "--python",
    faceRendererScript(),
    "--",
    "--glb",
    glb,
    "--out",
    outPath,
    "--resolution",
    "512",
    "--azimuth-deg",
    String(azimuthDeg),
  ];
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: 300000, maxBuffer: 16 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err !== null) {
        const tail = lastLines(String(stderr ?? ""), 20);
        const detail = tail.length > 0 ? tail : String((err as Error).message ?? err);
        reject(new StillRenderError(detail));
        return;
      }
      resolve();
    });
  });
}

type GroomSidecar = { entry: { file: string; color?: string; headBone?: string }; groomPath: string };

/** Strand-hair groom beside a finished GLB: ../strand_hair/strand-hair.json (supplied route) or the GLB's own dir. */
export function findGroomForGlb(glbPath: string): GroomSidecar | undefined {
  const dirs = [join(dirname(glbPath), "..", "strand_hair"), dirname(glbPath)];
  for (const dir of dirs) {
    const indexPath = join(dir, "strand-hair.json");
    if (!existsSync(indexPath)) continue;
    let index: Record<string, { file?: string }> | undefined;
    try {
      index = JSON.parse(readFileSync(indexPath, "utf8")) as Record<string, { file?: string }>;
    } catch {
      continue;
    }
    const entry = index[basename(glbPath)];
    if (entry?.file === undefined) continue;
    const groomPath = entry.file.startsWith("/") ? entry.file : join(dir, entry.file);
    if (existsSync(groomPath)) return { entry: entry as GroomSidecar["entry"], groomPath };
  }
  return undefined;
}

const REPO_ROOT_FOR_STILLS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

// Browser head captures are serialized: they share the one dev server and the
// one public strand-hair.json index they temporarily extend.
let browserChain: Promise<unknown> = Promise.resolve();
let devServerPromise: Promise<{ url: string; proc: { kill: (signal?: string) => void } }> | undefined;

async function ensureUiXrDevServer(): Promise<{ url: string; proc: { kill: (signal?: string) => void } }> {
  devServerPromise ??= (async () => {
    const { spawnPortlessDevServer } = (await import("../evidence/lib/portless-server.js")) as {
      spawnPortlessDevServer: (opts: { filter: string; cwd: string; readyTimeoutMs: number }) => Promise<{
        url: string;
        proc: { kill: (signal?: string) => void };
      }>;
    };
    const server = await spawnPortlessDevServer({
      filter: "@openclinxr/ui-xr",
      cwd: REPO_ROOT_FOR_STILLS,
      readyTimeoutMs: 180_000,
    });
    process.once("exit", () => {
      try {
        server.proc.kill("SIGTERM");
      } catch {
        /* the dev server dies with this process anyway */
      }
    });
    return server;
  })();
  return devServerPromise;
}

async function browserHeadStillOnce(glb: string, outPath: string): Promise<void> {
  const groom = findGroomForGlb(glb);
  if (groom === undefined) {
    throw new StillRenderError(`strand-hair head still: no groom beside ${glb}`);
  }
  const sha = createHash("sha256").update(readFileSync(glb)).digest("hex").slice(0, 8);
  const stem = `${basename(glb).replace(/\.glb$/i, "").replace(/[^A-Za-z0-9_-]+/g, "_")}-${sha}`;
  const publicDir = join(REPO_ROOT_FOR_STILLS, "apps/ui-xr/public/generated-humanoids");
  const indexPath = join(publicDir, "strand-hair.json");
  const indexBackup = readFileSync(indexPath);
  const glbLink = join(publicDir, `${stem}.glb`);
  const groomLink = join(publicDir, `${stem}.cxrhair`);
  const merged = {
    ...(JSON.parse(indexBackup.toString("utf8")) as Record<string, unknown>),
    [`${stem}.glb`]: { ...groom.entry, file: `${stem}.cxrhair` },
  };
  for (const link of [glbLink, groomLink]) if (existsSync(link)) unlinkSync(link);
  symlinkSync(glb, glbLink);
  symlinkSync(groom.groomPath, groomLink);
  await writeFile(indexPath, `${JSON.stringify(merged, null, 2)}\n`);
  let browser: { close: () => Promise<void> } | undefined;
  try {
    const { chromium } = (await import("../evidence/lib/slotted-playwright.js")) as unknown as {
      chromium: { launch: (opts: { headless: boolean }) => Promise<never> };
    };
    const server = await ensureUiXrDevServer();
    browser = (await chromium.launch({ headless: true })) as unknown as { close: () => Promise<void> };
    const page = await (browser as unknown as {
      newPage: (opts: { viewport: { width: number; height: number } }) => Promise<{
        goto: (url: string, opts: { waitUntil: string; timeout: number }) => Promise<void>;
        waitForFunction: (fn: () => unknown, arg: null, opts: { timeout: number }) => Promise<void>;
        evaluate: (fn: () => unknown) => Promise<unknown>;
        waitForTimeout: (ms: number) => Promise<void>;
        locator: (sel: string) => { count: () => Promise<number>; screenshot: (opts: { path: string }) => Promise<void> };
        screenshot: (opts: { path: string }) => Promise<void>;
      }>;
    }).newPage({ viewport: { width: 512, height: 512 } });
    const spec = {
      subjectId: stem,
      subjectKind: "glb",
      bodyGlb: `generated-humanoids/${stem}.glb`,
      strandHair: true,
      view: "three_quarter_left",
      focus: "head",
      subjectOnly: true,
      renderSize: 512,
      label: stem,
    };
    const url = `${server.url}isolated-subject.html?subject=${encodeURIComponent(JSON.stringify(spec))}`;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180_000 });
    // Wait for the lab evidence, but surface a lab refusal immediately
    // instead of timing out (the lab renders its error into #app).
    const deadline = Date.now() + 300_000;
    for (;;) {
      const state = (await page.evaluate(() => {
        const w = globalThis as unknown as { __openClinXrIsolatedSubjectEvidence?: { meshCount?: number } };
        const appText = document.querySelector("#app")?.textContent ?? "";
        return {
          ready: (w.__openClinXrIsolatedSubjectEvidence?.meshCount ?? 0) > 0,
          appText: appText.includes("Isolated subject lab error") ? appText.slice(0, 400) : "",
        };
      })) as { ready: boolean; appText: string };
      if (state.ready) break;
      if (state.appText) throw new StillRenderError(state.appText);
      if (Date.now() > deadline) throw new StillRenderError("strand-hair head still: lab evidence timed out");
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(1500);
    mkdirSync(dirname(outPath), { recursive: true });
    const canvas = page.locator("#isolated-subject-capture-canvas");
    if (await canvas.count()) {
      await canvas.screenshot({ path: outPath });
    } else {
      await page.screenshot({ path: outPath });
    }
  } finally {
    await browser?.close().catch(() => undefined);
    for (const link of [glbLink, groomLink]) {
      try {
        unlinkSync(link);
      } catch {
        /* already gone */
      }
    }
    await writeFile(indexPath, indexBackup).catch(() => undefined);
  }
}

/**
 * Production head three-quarter still with strand hair: the existing
 * isolated-subject browser lab (same loader path as the shipped cast),
 * framed on the head. Serialized across calls (see browserChain).
 */
export function defaultRenderHeadStill(glb: string, outPath: string): Promise<void> {
  const run = browserChain.then(
    () => browserHeadStillOnce(glb, outPath),
    () => browserHeadStillOnce(glb, outPath),
  );
  browserChain = run.catch(() => undefined);
  return run;
}

export interface StillStoreOptions {
  storeDir?: string;
  renderStill?: RenderStillFn;
  renderFaceStill?: RenderFaceStillFn;
  renderHeadStill?: RenderHeadStillFn;
}

export class StillStore {
  private readonly storeDir: string;
  private readonly renderStill: RenderStillFn;
  private readonly renderFaceStill: RenderFaceStillFn;
  private readonly renderHeadStill: RenderHeadStillFn;
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(opts: StillStoreOptions = {}) {
    this.storeDir = opts.storeDir ?? DEFAULT_STILLS_DIR;
    this.renderStill = opts.renderStill ?? defaultRenderStill;
    this.renderFaceStill = opts.renderFaceStill ?? defaultRenderFaceStill;
    this.renderHeadStill = opts.renderHeadStill ?? defaultRenderHeadStill;
  }

  async getStill(glbPath: string, view: StillView): Promise<{ bytes: Buffer; filePath: string; sha: string }> {
    const data = await readFile(glbPath).catch(() => undefined);
    if (data === undefined) {
      const e = new Error(`not found: ${glbPath}`) as Error & { status: number };
      (e as { status: number }).status = 404;
      throw e;
    }
    const sha = createHash("sha256").update(data).digest("hex");
    const dir = join(this.storeDir, sha);
    const filePath = join(dir, `${view}.png`);
    const hit = await stat(filePath)
      .then((s) => s.isFile())
      .catch(() => false);
    if (hit) {
      return { bytes: await readFile(filePath), filePath, sha };
    }
    const renderKey =
      view === "face" ? `${sha}:face` : view === "head_three_quarter" ? `${sha}:head` : `${sha}:canonical`;
    let pending = this.inflight.get(renderKey);
    if (pending === undefined) {
      pending = (async () => {
        mkdirSync(dir, { recursive: true });
        if (view === "face") {
          await this.renderFaceStill(glbPath, filePath, 0);
        } else if (view === "head_three_quarter") {
          // G2-3: with a groom beside the GLB the picture must show the
          // strands (browser lab); without one, the Blender head still at a
          // three-quarter azimuth is the finished head.
          if (findGroomForGlb(glbPath) !== undefined) {
            await this.renderHeadStill(glbPath, filePath);
          } else {
            await this.renderFaceStill(glbPath, filePath, HEAD_THREE_QUARTER_AZIMUTH_DEG);
          }
        } else {
          await this.renderStill(glbPath, dir);
        }
      })();
      this.inflight.set(renderKey, pending);
      // Drop the entry once settled so failures retry and successes hit disk.
      void pending.then(
        () => {
          this.inflight.delete(renderKey);
        },
        () => {
          this.inflight.delete(renderKey);
        },
      );
    }
    await pending;
    const rendered = await stat(filePath)
      .then((s) => s.isFile())
      .catch(() => false);
    if (!rendered) {
      throw new StillRenderError(`renderer did not write ${view}.png`);
    }
    return { bytes: await readFile(filePath), filePath, sha };
  }
}
