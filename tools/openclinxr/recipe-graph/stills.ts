/**
 * Recipe stills: cached PNG thumbnails for GLB nodes.
 *
 * Cache layout: <storeDir>/<sha256 of glb bytes>/<view>.png
 *
 * J2: person pictures (Patient, Face, Hair, Clothes — every skinned GLB)
 * are made by the one browser capture that can draw strand hair: the
 * isolated-subject lab, full person for front/side/three-quarter views and
 * the derived head box for face/head_three_quarter, on one shared light
 * grey background. One capture batch per GLB writes every person view, so
 * concurrent picture requests for the same person share it. Non-person
 * GLBs (equipment, rooms) keep the Blender pack; `--interior` is passed
 * only for the interior (room) view. There is no Blender head fallback:
 * a person with no groom is captured in the browser without strands,
 * exactly as built.
 *
 * J2-1: a capture never writes under the repo. The person GLB, its groom
 * and a synthetic strand-hair index are served by this process's own
 * capture file server (token routes over checked, registered files — no
 * request path reaches the filesystem unchecked) while the ui-xr dev
 * server serves only the lab page. Killing the process mid-capture
 * leaves nothing to restore: no tracked file is ever touched.
 *
 * J2-2: the ui-xr dev server is managed (UiXrDevServerManager): a failed
 * spawn is not cached, a dead server is restarted, and the server is
 * closed when idle and at process exit.
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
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

export type RenderStillFn = (glb: string, outDir: string, opts?: { interior?: boolean }) => Promise<void>;
/** One browser capture batch: writes every PERSON_STILL_VIEWS png into outDir. */
export type RenderPersonStillsFn = (glb: string, outDir: string) => Promise<void>;

/** J2-3: person views written by the browser capture, on PERSON_STILL_BACKGROUND. */
export const PERSON_STILL_VIEWS = [
  "front",
  "face",
  "head_three_quarter",
  "side",
  "three_quarter_left",
  "three_quarter_right",
] as const;
export type PersonStillView = (typeof PERSON_STILL_VIEWS)[number];
export const PERSON_STILL_BACKGROUND = "#dfe3e6";

const PERSON_VIEW_DEFS: Record<PersonStillView, { view: "front" | "side" | "three_quarter_left" | "three_quarter_right"; focus?: "head" }> = {
  front: { view: "front" },
  face: { view: "front", focus: "head" },
  head_three_quarter: { view: "three_quarter_left", focus: "head" },
  side: { view: "side" },
  three_quarter_left: { view: "three_quarter_left" },
  three_quarter_right: { view: "three_quarter_right" },
};

export const DEFAULT_STILLS_DIR = "/Volumes/files/openclinxr-assets/store/recipe-stills";
const RENDER_RESOLUTION = "384";
const PERSON_RENDER_SIZE = 512;
const PERSON_SETTLE_STEPS = 8;
const PERSON_SETTLE_STEP_MS = 250;

/**
 * J2-4: the capture lighting. Measured on the G1 person at the same camera
 * (store j2/exp): the lab's default rig renders strand hair near-black
 * (hair-mass mean 64/255, temple dark-pixel fraction 0.36) — the dark
 * jagged temple patch in the G2 Face/Hair stills. Hair self-shadow off,
 * body shadows off, longer settle (2 vs 48 steps) and 1024px all measured
 * pixel-identical (mean abs diff 0.04), so none of those is the cause.
 * The clinic product rig lifts the hair to mean 95 (temple dark 0.08) but
 * needs a room environment id the stills API does not carry; this
 * head-relative rig override (overhead key + frontal fill, ACES 0.9 —
 * the product rig's energies/positions in kind) reproduces it without
 * one: hair mean 88, temple dark 0.002, eyes normal. Hair shading itself
 * is untouched (frozen).
 */
export const PERSON_CAPTURE_RIG: Record<string, unknown> = {
  // K2-2: removeDefaultLights drops the lab's own ambient/key/fill (the old
  // rig was added on top of them, washing the forehead: cheek 206 vs the
  // clinic capture's 190). Energies retuned alone, measured on the same
  // person/camera (store k2/light): cheek-box mean 192.7 (clinic 190.3),
  // temple dark<60 fraction 0.002, forehead mean 190.6 with no clipped
  // pixels — hair readable, forehead not washed.
  removeDefaultLights: true,
  ambient: { color: "#dceee6", intensity: 1.0 },
  hemisphere: { skyColor: "#ffffff", groundColor: "#9a9a9a", intensity: 1.2 },
  directionals: [
    { color: "#fff1dd", intensity: 3.0, position: [0.2, 1.2, 0.6], relativeToHead: true },
    { color: "#ffffff", intensity: 2.6, position: [-0.2, 0.15, 1.4], relativeToHead: true },
    { color: "#eef2ff", intensity: 0.6, position: [2.5, 0.3, 0.2], relativeToHead: true },
  ],
  toneMapping: "ACESFilmic",
  exposure: 1.05,
};

function rendererScript(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "factory", "equipment-lane", "render-glb-multiview-pack.py");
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

/**
 * Production pack renderer: one Blender call writes the canonical views
 * into outDir. `--interior` (and only the interior view) is passed only
 * when `opts.interior` — rooms; every other pack is exterior-only (J2-6).
 */
export function defaultRenderStill(glb: string, outDir: string, opts?: { interior?: boolean }): Promise<void> {
  const bin = blenderBinary();
  const args = [
    "--background",
    "--python",
    rendererScript(),
    "--",
    "--glb",
    glb,
    "--out-dir",
    outDir,
    "--resolution",
    RENDER_RESOLUTION,
  ];
  if (opts?.interior === true) {
    args.push("--interior", "--only-view", "interior.png");
  }
  return new Promise((resolvePromise, reject) => {
    execFile(bin, args, { timeout: 300000, maxBuffer: 16 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err !== null) {
        const tail = lastLines(String(stderr ?? ""), 20);
        const detail = tail.length > 0 ? tail : String((err as Error).message ?? err);
        reject(new StillRenderError(detail));
        return;
      }
      resolvePromise();
    });
  });
}

type GroomSidecar = { entry: { file: string; color?: string; headBone?: string; headLocalToBone?: number[] }; groomPath: string };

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

/** A person GLB carries skins; equipment/room GLBs do not. Read from the GLB's own JSON chunk. */
export function isPersonGlbBytes(data: Uint8Array): boolean {
  try {
    if (data.length < 20) return false;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (view.getUint32(0, true) !== 0x46546c67) return false; // "glTF"
    const jsonLength = view.getUint32(12, true);
    if (view.getUint32(16, true) !== 0x4e4f534a) return false; // JSON chunk
    const jsonText = new TextDecoder().decode(data.subarray(20, 20 + jsonLength));
    const json = JSON.parse(jsonText) as { skins?: unknown[] };
    return Array.isArray(json.skins) && json.skins.length > 0;
  } catch {
    return false;
  }
}

// ── Capture file server (J2-1) ────────────────────────────────────────────────

export interface CaptureFilesHandle {
  baseUrl: string;
  token: string;
  glbUrl: string;
  groomUrl?: string;
  indexUrl?: string;
  close(): Promise<void>;
}

function checkedServableFile(path: string, ext: string, what: string): string {
  const abs = isAbsolute(path) ? path : resolve(path);
  const st = statSync(abs, { throwIfNoEntry: false });
  if (st === undefined || !st.isFile()) {
    throw new StillRenderError(`capture file server: ${what} not found: ${path}`);
  }
  if (extname(abs).toLowerCase() !== ext) {
    throw new StillRenderError(`capture file server: ${what} must be a ${ext} file: ${path}`);
  }
  return abs;
}

const CAPTURE_CONTENT_TYPES: Record<string, string> = {
  ".glb": "model/gltf-binary",
  ".cxrhair": "application/octet-stream",
  ".json": "application/json",
};

/**
 * Serves exactly the files registered at start(), under /capture/<token>/.
 * A request can only ever name a registered file by its registered
 * basename — segments are map keys, never filesystem paths — so traversal,
 * absolute paths and unknown tokens all answer 404.
 */
export class CaptureFileServer {
  static async start(input: {
    glbPath: string;
    groomPath?: string;
    groomEntry?: GroomSidecar["entry"];
  }): Promise<CaptureFilesHandle> {
    const glbAbs = checkedServableFile(input.glbPath, ".glb", "person GLB");
    const files = new Map<string, string>([["person.glb", glbAbs]]);
    let groomUrl: string | undefined;
    let indexUrl: string | undefined;
    let indexBody = "";
    if (input.groomPath !== undefined) {
      const groomAbs = checkedServableFile(input.groomPath, ".cxrhair", "strand groom");
      const groomName = basename(groomAbs);
      files.set(groomName, groomAbs);
      const entry = input.groomEntry ?? { file: groomName };
      indexBody = `${JSON.stringify({ [basename(glbAbs)]: { ...entry, file: groomName } }, null, 2)}\n`;
    }
    const token = randomBytes(16).toString("hex");
    const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
      res.setHeader("access-control-allow-origin", "*");
      res.setHeader("access-control-allow-methods", "GET, HEAD, OPTIONS");
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const parts = url.pathname.split("/").filter((p) => p.length > 0);
      const name = parts.length === 3 && parts[0] === "capture" && parts[1] === token ? parts[2] : undefined;
      const isIndex = name === "strand-hair.json" && indexBody.length > 0;
      const file = name === undefined ? undefined : files.get(name);
      if (!isIndex && file === undefined) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "content-type": "text/plain" });
        res.end("method not allowed");
        return;
      }
      if (isIndex) {
        const body = Buffer.from(indexBody, "utf8");
        res.writeHead(200, {
          "content-type": "application/json",
          "content-length": String(body.length),
          "cache-control": "public, max-age=3600",
        });
        res.end(req.method === "HEAD" ? undefined : body);
        return;
      }
      const abs = file as string;
      let size: number;
      try {
        size = statSync(abs).size;
      } catch {
        // The registered file was removed mid-capture (e.g. a concurrent
        // rebake): answer 404, never crash the capture process.
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
        return;
      }
      res.writeHead(200, {
        "content-type": CAPTURE_CONTENT_TYPES[extname(abs).toLowerCase()] ?? "application/octet-stream",
        "content-length": String(size),
        // Token routes are immutable for this capture session; caching is
        // what lets several views in one session load the person once.
        "cache-control": "public, max-age=3600",
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      const stream = createReadStream(abs);
      stream.on("error", () => res.destroy());
      stream.pipe(res);
    });
    await new Promise<void>((resolvePromise, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolvePromise());
    });
    const addr = server.address();
    if (addr === null || typeof addr === "string") {
      server.close();
      throw new StillRenderError("capture file server: no bound address");
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    if (input.groomPath !== undefined) {
      groomUrl = `${baseUrl}/capture/${token}/${basename(input.groomPath)}`;
      indexUrl = `${baseUrl}/capture/${token}/strand-hair.json`;
    }
    let closed = false;
    return {
      baseUrl,
      token,
      glbUrl: `${baseUrl}/capture/${token}/person.glb`,
      groomUrl,
      indexUrl,
      close: () =>
        closed
          ? Promise.resolve()
          : new Promise<void>((resolvePromise) => {
              closed = true;
              (server as Server & { closeAllConnections?: () => void }).closeAllConnections?.();
              server.close(() => resolvePromise());
            }),
    };
  }
}

// ── ui-xr dev server management (J2-2) ───────────────────────────────────────

export interface DevServerProcLike {
  pid?: number;
  exitCode?: number | null;
  signalCode?: string | null;
  kill: (signal?: string) => unknown;
  once?: (event: string, cb: () => void) => unknown;
  off?: (event: string, cb: () => void) => unknown;
}

export interface DevServerHandleLike {
  url: string;
  proc: DevServerProcLike;
  stop?: () => Promise<void> | void;
}

export type SpawnDevServerFn = () => Promise<DevServerHandleLike>;

const REPO_ROOT_FOR_STILLS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const DEV_SERVER_IDLE_MS = 30_000;

function procAlive(proc: DevServerProcLike): boolean {
  return (proc.exitCode ?? null) === null && (proc.signalCode ?? null) === null;
}

/**
 * Owns the one ui-xr dev server the browser captures share.
 * - A rejected spawn is dropped, never cached: the next ensure() retries.
 * - A server whose process died is restarted on the next ensure().
 * - Idle for `idleMs` (default 30 s) closes it; close() stops it now;
 *   process exit kills the current child synchronously (best effort —
 *   an async group kill cannot run during exit; the portless orphan
 *   sweep reaps any wrapper left parented to init).
 */
export class UiXrDevServerManager {
  private current: Promise<DevServerHandleLike> | undefined;
  private handle: DevServerHandleLike | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private leases = 0;
  private exitArmed = false;
  private readonly onExit = (): void => {
    // Synchronous best effort at process exit: signal the child's whole
    // process group (the portless spawner leads its own group, wrapper +
    // Vite), falling back to the wrapper pid. The awaited group kill in
    // close()/idle cannot run during exit; the next spawn's orphan sweep
    // reaps any wrapper left parented to init.
    const proc = this.handle?.proc;
    if (proc === undefined) return;
    try {
      if (proc.pid !== undefined) {
        try {
          process.kill(-proc.pid, "SIGTERM");
          return;
        } catch {
          /* not a group leader — fall through to the pid */
        }
      }
      proc.kill("SIGTERM");
    } catch {
      /* the child dies with this process group anyway */
    }
  };

  constructor(private readonly opts: { spawn?: SpawnDevServerFn; idleMs?: number } = {}) {}

  private async defaultSpawn(): Promise<DevServerHandleLike> {
    const { spawnPortlessDevServer, stopPortlessDevServer } = (await import("../evidence/lib/portless-server.js")) as unknown as {
      spawnPortlessDevServer: (o: { filter: string; cwd: string; readyTimeoutMs: number }) => Promise<{
        url: string;
        proc: DevServerProcLike;
      }>;
      stopPortlessDevServer: (p: unknown) => Promise<void>;
    };
    const server = await spawnPortlessDevServer({
      filter: "@openclinxr/ui-xr",
      cwd: REPO_ROOT_FOR_STILLS,
      readyTimeoutMs: 180_000,
    });
    return {
      url: server.url,
      proc: server.proc,
      stop: async () => {
        await stopPortlessDevServer(server.proc);
      },
    };
  }

  private spawnFn(): Promise<DevServerHandleLike> {
    return this.opts.spawn !== undefined ? this.opts.spawn() : this.defaultSpawn();
  }

  private armExit(): void {
    if (this.exitArmed) return;
    this.exitArmed = true;
    process.once("exit", this.onExit);
  }

  private disarmExit(): void {
    if (!this.exitArmed) return;
    this.exitArmed = false;
    process.off("exit", this.onExit);
  }

  private watchExit(handle: DevServerHandleLike): void {
    handle.proc.once?.("exit", () => {
      if (this.handle === handle) {
        this.handle = undefined;
        this.current = undefined;
        if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
        this.idleTimer = undefined;
      }
    });
  }

  /**
   * Hold the server for a capture: idle close is suspended while any lease
   * is held (a multi-view batch routinely outlives the idle window).
   * Pair every acquire() with release().
   */
  async acquire(): Promise<DevServerHandleLike> {
    const handle = await this.ensure();
    this.leases += 1;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    return handle;
  }

  release(): void {
    this.leases = Math.max(0, this.leases - 1);
    if (this.leases === 0) this.touch();
  }

  /** Reset the idle clock (called on ensure and after each capture). No-op while leased. */
  touch(): void {
    if (this.leases > 0) return;
    const idleMs = this.opts.idleMs ?? DEV_SERVER_IDLE_MS;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (!(idleMs > 0)) return;
    this.idleTimer = setTimeout(() => {
      void this.close();
    }, idleMs);
    this.idleTimer.unref?.();
  }

  async ensure(): Promise<DevServerHandleLike> {
    this.armExit();
    if (this.current !== undefined) {
      let existing: DevServerHandleLike | undefined;
      let failed = false;
      try {
        existing = await this.current;
      } catch {
        failed = true;
      }
      if (!failed && existing !== undefined && procAlive(existing.proc)) {
        this.touch();
        return existing;
      }
      this.current = undefined;
      this.handle = undefined;
      if (existing !== undefined) {
        try {
          await existing.stop?.();
        } catch {
          /* already dead */
        }
      }
    }
    const pending = (async () => {
      const handle = await this.spawnFn();
      this.handle = handle;
      this.watchExit(handle);
      return handle;
    })();
    this.current = pending;
    // A rejection must never be cached: drop it so the next ensure retries.
    pending.catch(() => {
      if (this.current === pending) {
        this.current = undefined;
        this.handle = undefined;
      }
    });
    const handle = await pending;
    this.touch();
    return handle;
  }

  async close(): Promise<void> {
    this.leases = 0;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    const pending = this.current;
    const handle = this.handle;
    this.current = undefined;
    this.handle = undefined;
    this.disarmExit();
    let stopTarget = handle;
    if (stopTarget === undefined && pending !== undefined) {
      try {
        stopTarget = await pending;
      } catch {
        return;
      }
    }
    if (stopTarget === undefined) return;
    try {
      if (stopTarget.stop !== undefined) {
        await stopTarget.stop();
      } else {
        stopTarget.proc.kill("SIGTERM");
      }
    } catch {
      /* already gone */
    }
  }
}

let sharedDevServerManager: UiXrDevServerManager | undefined;
function defaultDevServerManager(): UiXrDevServerManager {
  sharedDevServerManager ??= new UiXrDevServerManager();
  return sharedDevServerManager;
}

// ── Browser person capture (J2-3) ────────────────────────────────────────────

export interface PersonCaptureOptions {
  devServer?: UiXrDevServerManager;
  /** Injectable for tests; defaults to the slotted Playwright chromium. */
  launchBrowser?: () => Promise<unknown>;
  settleSteps?: number;
  renderSize?: number;
  hairSelfShadow?: boolean;
  background?: string;
  productEnvironmentId?: string;
  rigOverride?: Record<string, unknown>;
  bodyShadowsOff?: boolean;
  /** Restrict the batch to these views (capture experiments; StillStore renders all). */
  onlyViews?: readonly PersonStillView[];
}

/**
 * K2-1: on macOS the headless browser draws on the GPU (the flags the rest
 * of this repo launches with); elsewhere the plain headless launch stands.
 * Software rendering (SwiftShader) made a person batch take minutes.
 */
export function personCaptureLaunchArgs(platform: string): string[] {
  return platform === "darwin" ? ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] : [];
}

/** K2-1: print the WebGL renderer actually used, so a proof shows GPU vs software. */
async function printWebglRenderer(page: CapturePageLike): Promise<void> {
  try {
    const renderer = await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      if (!gl) return "no-webgl2";
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    });
    if (typeof renderer === "string" && renderer.length > 0) {
      console.log(`WEBGL_RENDERER ${renderer} args: ${personCaptureLaunchArgs(process.platform).join(" ") || "(none)"}`);
    }
  } catch {
    /* the capture itself reports any real rendering failure */
  }
}

interface CapturePageLike {
  goto: (url: string, opts: { waitUntil: string; timeout: number }) => Promise<void>;
  evaluate: (fn: (arg: never) => unknown, arg?: unknown) => Promise<unknown>;
  waitForTimeout: (ms: number) => Promise<void>;
  locator: (sel: string) => { count: () => Promise<number>; screenshot: (opts: { path: string }) => Promise<void> };
  screenshot: (opts: { path: string }) => Promise<void>;
}

interface CaptureBrowserLike {
  newPage: (opts: { viewport: { width: number; height: number } }) => Promise<CapturePageLike>;
  close: () => Promise<void>;
}

/**
 * One browser capture batch for one person GLB: one browser, one page,
 * every person view in turn (the lab spec fixes the camera per load, so
 * views are sequential loads of the same page; the file server's cache
 * headers make the browser fetch the GLB/groom once). Strands attach
 * through the shipped lab-page hook (`__openClinXrLoadStrandHair`, the
 * same `loadStrandHair` the app uses) against this session's synthetic
 * hair index — never the tracked public index.
 */
export async function defaultRenderPersonStills(glb: string, outDir: string, opts: PersonCaptureOptions = {}): Promise<void> {
  const groom = findGroomForGlb(glb);
  let glbBytes: Buffer;
  try {
    glbBytes = readFileSync(glb);
  } catch {
    throw new StillRenderError(`person still: cannot read GLB ${glb}`);
  }
  const sha = createHash("sha256").update(glbBytes).digest("hex").slice(0, 8);
  const stem = `${basename(glb).replace(/\.glb$/i, "").replace(/[^A-Za-z0-9_-]+/g, "_")}-${sha}`;
  const renderSize = opts.renderSize ?? PERSON_RENDER_SIZE;
  const settleSteps = opts.settleSteps ?? PERSON_SETTLE_STEPS;
  const files = await CaptureFileServer.start({
    glbPath: glb,
    groomPath: groom?.groomPath,
    groomEntry: groom?.entry,
  });
  const manager = opts.devServer ?? defaultDevServerManager();
  let browser: CaptureBrowserLike | undefined;
  let leased = false;
  try {
    const server = await manager.acquire();
    leased = true;
    const launch =
      opts.launchBrowser ??
      (async () => {
        const { chromium } = (await import("../evidence/lib/slotted-playwright.js")) as unknown as {
          chromium: { launch: (o: { headless: boolean; args?: string[] }) => Promise<unknown> };
        };
        return chromium.launch({ headless: true, args: personCaptureLaunchArgs(process.platform) });
      });
    browser = (await launch()) as CaptureBrowserLike;
    const page = await browser.newPage({ viewport: { width: renderSize, height: renderSize } });
    await printWebglRenderer(page);
    mkdirSync(outDir, { recursive: true });
    for (const view of opts.onlyViews ?? PERSON_STILL_VIEWS) {
      await capturePersonView(page, {
        serverUrl: server.url,
        files,
        groomPresent: groom !== undefined,
        actorFile: basename(glb),
        stem,
        view,
        outPath: join(outDir, `${view}.png`),
        renderSize,
        settleSteps,
        background: opts.background ?? PERSON_STILL_BACKGROUND,
        hairSelfShadow: opts.hairSelfShadow,
        productEnvironmentId: opts.productEnvironmentId,
        rigOverride: opts.rigOverride,
        bodyShadowsOff: opts.bodyShadowsOff === true,
      });
    }
  } finally {
    await browser?.close().catch(() => undefined);
    await files.close().catch(() => undefined);
    if (leased) manager.release();
  }
}

async function capturePersonView(
  page: CapturePageLike,
  input: {
    serverUrl: string;
    files: CaptureFilesHandle;
    groomPresent: boolean;
    actorFile: string;
    stem: string;
    view: PersonStillView;
    outPath: string;
    renderSize: number;
    settleSteps: number;
    background: string;
    hairSelfShadow?: boolean;
    productEnvironmentId?: string;
    rigOverride?: Record<string, unknown>;
    bodyShadowsOff: boolean;
  },
): Promise<void> {
  const def = PERSON_VIEW_DEFS[input.view];
  const spec = {
    subjectId: input.stem,
    subjectKind: "glb",
    bodyGlb: input.files.glbUrl,
    view: def.view,
    ...(def.focus !== undefined ? { focus: def.focus } : {}),
    subjectOnly: true,
    renderSize: input.renderSize,
    label: `${input.stem}-${input.view}`,
    ...(input.productEnvironmentId !== undefined ? { productEnvironmentId: input.productEnvironmentId } : {}),
    rigOverride: input.rigOverride ?? (input.productEnvironmentId !== undefined ? undefined : PERSON_CAPTURE_RIG),
  };
  const params = new URLSearchParams({
    subject: JSON.stringify(spec),
    hair: "strand",
    openclinxrDeterministicCapture: "1",
  });
  if (input.hairSelfShadow === false) params.set("hairSelfShadow", "0");
  const url = `${input.serverUrl}isolated-subject.html?${params.toString()}`;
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
    if (Date.now() > deadline) throw new StillRenderError(`person still ${input.view}: lab evidence timed out`);
    await page.waitForTimeout(500);
  }
  if (input.groomPresent) {
    const attached = await page.evaluate(
      async (a: { assetPath: string; indexUrl?: string }) => {
        const w = globalThis as unknown as {
          __openClinXrLoadStrandHair?: (assetPath: string, options?: { indexUrl?: string }) => Promise<boolean>;
        };
        if (typeof w.__openClinXrLoadStrandHair !== "function") {
          throw new Error("strand hair hook absent from lab page");
        }
        return w.__openClinXrLoadStrandHair(a.assetPath, a.indexUrl !== undefined ? { indexUrl: a.indexUrl } : undefined);
      },
      { assetPath: input.actorFile, indexUrl: input.files.indexUrl },
    );
    if (attached !== true) {
      throw new StillRenderError(`person still ${input.view}: strand attach returned ${String(attached)}`);
    }
  }
  // Shared light-grey background for every person picture: the pinned lab
  // has no background spec field, so the capture sets scene.background
  // (its clear colour) before the screenshot.
  await page.evaluate(
    (bg: string) => {
      const g = globalThis as unknown as {
        __openClinXrIsolatedSceneRoot?: { parent?: { background?: { set?: (c: string) => void } | null } | null };
        __openClinXrIsolatedRenderFrame?: () => void;
      };
      const scene = g.__openClinXrIsolatedSceneRoot?.parent;
      if (scene?.background && typeof scene.background.set === "function") scene.background.set(bg);
      g.__openClinXrIsolatedRenderFrame?.();
    },
    input.background,
  );
  if (input.bodyShadowsOff) {
    await page.evaluate(() => {
      const root = (globalThis as unknown as { __openClinXrIsolatedSceneRoot?: { traverse: (cb: (o: { castShadow?: boolean; receiveShadow?: boolean }) => void) => void } })
        .__openClinXrIsolatedSceneRoot;
      root?.traverse((o) => {
        o.castShadow = false;
        o.receiveShadow = false;
      });
      (globalThis as unknown as { __openClinXrIsolatedRenderFrame?: () => void }).__openClinXrIsolatedRenderFrame?.();
    });
  }
  // Settle the strands through real frames (each render steps the sim),
  // then capture.
  for (let i = 0; i < input.settleSteps; i += 1) {
    await page.evaluate(() => {
      (globalThis as unknown as { __openClinXrIsolatedRenderFrame?: () => void }).__openClinXrIsolatedRenderFrame?.();
    });
    await page.waitForTimeout(PERSON_SETTLE_STEP_MS);
  }
  const canvas = page.locator("#isolated-subject-capture-canvas");
  if (await canvas.count()) {
    await canvas.screenshot({ path: input.outPath });
  } else {
    await page.screenshot({ path: input.outPath });
  }
}

export interface StillStoreOptions {
  storeDir?: string;
  renderStill?: RenderStillFn;
  renderPersonStills?: RenderPersonStillsFn;
}

export class StillStore {
  private readonly storeDir: string;
  private readonly renderStill: RenderStillFn;
  private readonly renderPersonStills: RenderPersonStillsFn;
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(opts: StillStoreOptions = {}) {
    this.storeDir = opts.storeDir ?? DEFAULT_STILLS_DIR;
    this.renderStill = opts.renderStill ?? defaultRenderStill;
    this.renderPersonStills = opts.renderPersonStills ?? defaultRenderPersonStills;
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
    // Cache layout is versioned by capture method: person views live under
    // <sha>/person/ and the room interior under <sha>/interior/, so a warm
    // cache from the pre-J2 pack renderer (bald Blender fronts, corner
    // interior) can never be served for pictures the new capture owns.
    const person = isPersonGlbBytes(data) && (PERSON_STILL_VIEWS as readonly string[]).includes(view);
    const methodDir = view === "interior" ? join(dir, "interior") : person ? join(dir, "person") : dir;
    const filePath = join(methodDir, `${view}.png`);
    const hit = await stat(filePath)
      .then((s) => s.isFile())
      .catch(() => false);
    if (hit) {
      return { bytes: await readFile(filePath), filePath, sha };
    }
    const renderKey =
      view === "interior" ? `${sha}:interior` : person ? `${sha}:person` : `${sha}:canonical`;
    let pending = this.inflight.get(renderKey);
    if (pending === undefined) {
      pending = (async () => {
        // A concurrent batch for this sha may have finished (and its
        // inflight entry been dropped) between our cache check above and
        // here; serve its files instead of rendering a second time.
        const raced = await stat(filePath)
          .then((s) => s.isFile())
          .catch(() => false);
        if (raced) return;
        mkdirSync(methodDir, { recursive: true });
        if (view === "interior") {
          await this.renderStill(glbPath, methodDir, { interior: true });
        } else if (person) {
          await this.renderPersonStills(glbPath, methodDir);
        } else {
          await this.renderStill(glbPath, methodDir, { interior: false });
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
