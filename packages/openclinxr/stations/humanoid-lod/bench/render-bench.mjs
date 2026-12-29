// render-bench.mjs: render cost of humanoid LOD tiers with vsync off.
// node bench/render-bench.mjs --catalog <dir> [--catalog <dir> ...] --out <dir> [--seconds 10]
// Loads 8 skinned actors (catalogs cycled) at fixed distances, plays each GLB's first clip, and samples
// CPU frame time (rAF deltas, vsync and frame-rate limit off), GPU time (EXT_disjoint_timer_query_webgl2),
// drawn triangles, GLB bytes fetched, time to first frame, and an estimate of GPU bytes, once with every actor on the full tier and once with
// tiers chosen per distance (full < 3 m, approach < 7 m, room beyond; the runtime's thresholds).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const threeRoot = dirname(dirname(require.resolve("three")));
const args = process.argv.slice(2);
const catalogs = args.flatMap((value, index) => (args[index - 1] === "--catalog" ? [resolve(value)] : []));
const out = resolve(args[args.indexOf("--out") + 1] ?? "render-bench-out");
const seconds = Number(args.includes("--seconds") ? args[args.indexOf("--seconds") + 1] : 10);
export const DISTANCES_M = (process.env.BENCH_DISTANCES ?? "1.5,2.5,4,5,6,8,10,12").split(",").map(Number);
const THRESHOLDS_M = [3, 7];
const tierFor = (distance) => (distance < THRESHOLDS_M[0] ? "full" : distance < THRESHOLDS_M[1] ? "approach" : "room");

const page = /* html */ `<!doctype html><html><body style="margin:0;background:#111">
<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script>
<script type="module">
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
const { actors, seconds } = window.__bench;
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(1); renderer.setSize(innerWidth, innerHeight); document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x202630);
scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 1.5));
const sun = new THREE.DirectionalLight(0xffffff, 2); sun.position.set(2, 5, 3); scene.add(sun);
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.05, 100);
camera.position.set(0, 1.6, 0); camera.lookAt(0, 1.4, -6);
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const mixers = [];
let gpuBytes = 0;
const seenTex = new Set();
// Fetch and parse in parallel, as the app does; timeToFirstFrameMs runs from navigation to the first frame with every actor.
const loaded = await Promise.all(actors.map((actor) => loader.loadAsync(actor.url)));
for (const [i, actor] of actors.entries()) {
  const gltf = loaded[i];
  const angle = (i % 2 ? 1 : -1) * (0.12 + 0.05 * i);
  gltf.scene.position.set(Math.sin(angle) * actor.distance, 0, -Math.cos(angle) * actor.distance);
  gltf.scene.rotation.y = -angle;
  scene.add(gltf.scene);
  if (gltf.animations[0]) { const m = new THREE.AnimationMixer(gltf.scene); m.clipAction(gltf.animations[0]).play(); mixers.push(m); }
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    o.frustumCulled = false;
    const g = o.geometry;
    for (const a of Object.values(g.attributes)) gpuBytes += a.array.byteLength;
    for (const list of Object.values(g.morphAttributes)) for (const a of list) gpuBytes += a.array.byteLength;
    if (g.index) gpuBytes += g.index.array.byteLength;
    for (const mat of [o.material].flat()) for (const v of Object.values(mat)) {
      if (v && v.isTexture && v.image && !seenTex.has(v.image)) { seenTex.add(v.image); gpuBytes += Math.round(v.image.width * v.image.height * 4 * 4 / 3); }
    }
  });
}
const gl = renderer.getContext();
const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
const clock = new THREE.Clock();
const cpu = [], gpu = [], pending = [];
let last = performance.now(), triangles = 0;
const started = performance.now();
let firstFrameMs = null;
function frame() {
  const now = performance.now(); cpu.push(now - last); last = now;
  firstFrameMs ??= now;
  const dt = clock.getDelta(); for (const m of mixers) m.update(dt);
  let q = null; if (ext) { q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q); }
  renderer.render(scene, camera);
  if (q) { gl.endQuery(ext.TIME_ELAPSED_EXT); pending.push(q); }
  triangles = renderer.info.render.triangles;
  while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
    const done = pending.shift();
    if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) gpu.push(gl.getQueryParameter(done, gl.QUERY_RESULT) / 1e6);
    gl.deleteQuery(done);
  }
  if (now - started < seconds * 1000) requestAnimationFrame(frame);
  else {
    const stat = (xs) => { const s = xs.slice(30).sort((a, b) => a - b); return s.length ? { n: s.length, median: s[s.length >> 1], p95: s[Math.floor(s.length * 0.95)] } : null; };
    window.__benchResult = { timeToFirstFrameMs: firstFrameMs, cpuFrameMs: stat(cpu), gpuMs: stat(gpu), gpuTimerAvailable: !!ext, triangles, gpuBytesEstimate: gpuBytes, textures: seenTex.size, renderer: gl.getParameter(gl.RENDERER) };
  }
}
requestAnimationFrame(frame);
</script></body></html>`;

/** Resolve a request remainder under a served folder, or null when it leaves it. */
export function resolveInsideDir(baseDir, rest) {
  if (rest.includes("\0") || rest.includes("\\")) return null;
  const file = resolve(baseDir, rest);
  const rel = relative(resolve(baseDir), file);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return file;
}

export function createBenchServer(catalogDirs) {
  const state = { glbBytesServed: 0 };
  const server = createServer(async (req, res) => {
    let reqPath;
    try {
      reqPath = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    } catch {
      res.writeHead(404);
      res.end();
      return;
    }
    const match = /^\/catalog\/(\d+)\/(.+)$/u.exec(reqPath);
    const catalogIndex = match ? Number(match[1]) : -1;
    const file = reqPath.startsWith("/three/")
      ? resolveInsideDir(threeRoot, reqPath.slice(7))
      : match && catalogDirs[catalogIndex] !== undefined
        ? resolveInsideDir(catalogDirs[catalogIndex], match[2])
        : null;
    try {
      if (reqPath === "/") { res.writeHead(200, { "content-type": "text/html" }); res.end(page); return; }
      if (!file) throw new Error("not found");
      const body = await readFile(file);
      if (file.endsWith(".glb")) state.glbBytesServed += body.length;
      res.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript" : "model/gltf-binary" }); res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  return { server, state };
}

async function runMode(browser, port, mode, state) {
  state.glbBytesServed = 0;
  const actors = DISTANCES_M.map((distance, i) => {
    const tier = mode === "auto" ? tierFor(distance) : mode;
    return { distance, tier, catalog: catalogs[i % catalogs.length], url: `/catalog/${i % catalogs.length}/tiers/${tier}.glb` };
  });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const tab = await context.newPage();
  tab.on("crash", () => process.stdout.write(`render-bench: ${mode} page crashed\n`));
  tab.on("console", (m) => { if (m.type() === "error") process.stdout.write(`render-bench: console ${m.text()}\n`); });
  tab.on("pageerror", (e) => process.stdout.write(`render-bench: pageerror ${e.message}\n`));
  await tab.addInitScript((bench) => { window.__bench = bench; }, { actors: actors.map(({ url, distance }) => ({ url, distance })), seconds });
  await tab.goto(`http://127.0.0.1:${port}/`);
  await tab.waitForFunction(() => window.__benchResult, null, { timeout: (seconds + 240) * 1000 });
  const result = { ...(await tab.evaluate(() => window.__benchResult)), glbBytesFetched: state.glbBytesServed };
  await tab.screenshot({ path: join(out, `${mode}.png`) });
  await context.close();
  return { mode, actors: actors.map(({ distance, tier, catalog }) => ({ distance, tier, catalog })), ...result };
}

async function main() {
  if (!catalogs.length || !args.includes("--out")) throw new Error("usage: --catalog <dir> [...] --out <dir>");
  await mkdir(out, { recursive: true });
  // Local HTTP, not page.route: a fulfilled GLB body travels base64 over the DevTools pipe, which closes past 100 MB.
  const { server, state } = createBenchServer(catalogs);
  const port = await new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port)));
  const browser = await chromium.launch({
    args: [...(process.platform === "darwin" ? ["--use-angle=metal"] : []), ...(process.env.BENCH_VSYNC ? [] : ["--disable-gpu-vsync", "--disable-frame-rate-limit"])],
  });
  try {
    const results = [];
    for (const mode of (process.env.BENCH_MODES ?? "full,auto,full,auto").split(",")) {
      process.stdout.write(`render-bench: ${mode}\n`);
      results.push(await runMode(browser, port, mode, state));
    }
    await writeFile(join(out, "render-bench.json"), `${JSON.stringify({ seconds, thresholdsM: THRESHOLDS_M, results }, null, 2)}\n`);
    for (const r of results) {
      process.stdout.write(`${r.mode} ttff ${r.timeToFirstFrameMs?.toFixed(0)}ms fetched ${(r.glbBytesFetched / 1e6).toFixed(0)}MB cpu ${r.cpuFrameMs?.median.toFixed(2)}/${r.cpuFrameMs?.p95.toFixed(2)} gpu ${r.gpuMs?.median.toFixed(2) ?? "n/a"}/${r.gpuMs?.p95.toFixed(2) ?? "n/a"} tris ${r.triangles} bytes ${(r.gpuBytesEstimate / 1e6).toFixed(0)}MB\n`);
    }
  } finally {
    await browser.close();
    server.close();
  }
}

const isDirectRun = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) await main();
