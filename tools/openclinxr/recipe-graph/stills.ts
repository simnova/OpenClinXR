/**
 * Recipe stills: cached PNG thumbnails for GLB nodes.
 *
 * Cache layout: <storeDir>/<sha256 of glb bytes>/<view>.png
 * The renderer writes all four canonical views in one Blender call;
 * concurrent requests for the same sha share one render promise.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const STILL_VIEWS = ["front", "side", "three_quarter_left", "three_quarter_right", "face"] as const;
export type StillView = (typeof STILL_VIEWS)[number];

export function isStillView(v: string): v is StillView {
  return (STILL_VIEWS as readonly string[]).includes(v);
}

export type RenderStillFn = (glb: string, outDir: string) => Promise<void>;
export type RenderFaceStillFn = (glb: string, outPath: string) => Promise<void>;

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
export function defaultRenderFaceStill(glb: string, outPath: string): Promise<void> {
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

export interface StillStoreOptions {
  storeDir?: string;
  renderStill?: RenderStillFn;
  renderFaceStill?: RenderFaceStillFn;
}

export class StillStore {
  private readonly storeDir: string;
  private readonly renderStill: RenderStillFn;
  private readonly renderFaceStill: RenderFaceStillFn;
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(opts: StillStoreOptions = {}) {
    this.storeDir = opts.storeDir ?? DEFAULT_STILLS_DIR;
    this.renderStill = opts.renderStill ?? defaultRenderStill;
    this.renderFaceStill = opts.renderFaceStill ?? defaultRenderFaceStill;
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
    const renderKey = view === "face" ? `${sha}:face` : `${sha}:canonical`;
    let pending = this.inflight.get(renderKey);
    if (pending === undefined) {
      pending = (async () => {
        mkdirSync(dir, { recursive: true });
        if (view === "face") {
          await this.renderFaceStill(glbPath, filePath);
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
