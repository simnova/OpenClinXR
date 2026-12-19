// A39 diagnostic fragment capture driver: loads the advanced harness ONCE
// per actor (geometric direct, env1024, lobe128, seed0, scalar OD, physical
// frame), then renders successive A39 uniform passes into the dedicated
// RGBA32F hires target (pre-SSAA-reconstruction 5120x4000 raster) and saves
// top-origin float32 crops for the registered regions (16 native-px halo).
// Usage: ISO_CAMJSON=<1280 cam json> A39_CANONICAL_URL=/generated-humanoids/<...>.bin \
//   A39_GROOM_JSON=<guides-clinic.json> A39_PASSES=id,pos,od \
//   tsx a39-capture.mts <nurse|robert> <outRoot> <label>
// Env: A39_PASSES comma list of id,pos,tan,od,near,far,u0,u1,u2,u3,direct,secondary.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const W = process.cwd();
const { chromium } = await import(path.join(W, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));
const { spawnPortlessDevServer, stopPortlessDevServer } = await import(path.join(W, "tools/openclinxr/evidence/lib/portless-server.ts"));

const [slug = "", outRoot = "", label = ""] = process.argv.slice(2);
if (!["nurse", "robert"].includes(slug) || !outRoot || !label) throw new Error("usage: a39-capture.mts <nurse|robert> <outRoot> <label>");
const GLB = slug === "nurse" ? "mpfb-clinical-nurse-adult.glb" : "mpfb-gown-ed-robert-hayes.glb";
const CAMNAME = slug === "nurse" ? "profile_p" : "rear34";
const HDRI = "/cagematch/kevin-parity/studio_small_09_2k.hdr";
const camJsonPath = process.env.ISO_CAMJSON || "";
if (!camJsonPath) throw new Error("ISO_CAMJSON required");
const CANONICAL_URL = process.env.A39_CANONICAL_URL || "";
if (!CANONICAL_URL) throw new Error("A39_CANONICAL_URL required");
const GROOM_JSON = process.env.A39_GROOM_JSON ? JSON.parse(await readFile(process.env.A39_GROOM_JSON, "utf8")) : null;
const TRANSPORT_GROOM: number[] | null = GROOM_JSON ? (GROOM_JSON.capsulesInfo?.groomMatrixWorld ?? GROOM_JSON.groomMatrixWorld ?? null) : null;
if (!TRANSPORT_GROOM) throw new Error("A39_GROOM_JSON with groomMatrixWorld required — refusing unframed capture");
const PASSES = (process.env.A39_PASSES || "id,pos,tan,od,near,far,u0,u1,u2,u3,direct,secondary").split(",").map((s: string) => s.trim()).filter(Boolean);
const PASS_DEFS: Record<string, { mode: number; channel: number }> = {
  id: { mode: 1, channel: 0 }, pos: { mode: 2, channel: 0 }, tan: { mode: 3, channel: 0 },
  od: { mode: 4, channel: 0 }, near: { mode: 5, channel: 0 }, far: { mode: 6, channel: 0 },
  u0: { mode: 7, channel: 0 }, u1: { mode: 7, channel: 1 }, u2: { mode: 7, channel: 2 }, u3: { mode: 7, channel: 3 },
  secondary: { mode: 8, channel: 0 }, direct: { mode: 9, channel: 0 },
};
for (const p of PASSES) if (!PASS_DEFS[p]) throw new Error(`unknown A39 pass ${p}`);
// Native regions (x0,x1,y0,y1) top-origin at 1280x1000; halo 16 native px.
const HALO = 16;
const REGIONS: Record<string, Record<string, [number, number, number, number]>> = {
  nurse: { upper: [550, 710, 350, 470], hanging: [600, 760, 700, 820] },
  robert: { whorl: [620, 760, 380, 500], lower: [580, 720, 560, 680] },
};
const camData = JSON.parse(await readFile(camJsonPath, "utf8"));
const cam = camData.cameras[CAMNAME];
if (!cam) throw new Error(`no camera ${CAMNAME} in ${camJsonPath}`);
const [width, height] = cam.resolution as [number, number];
if (width !== 1280 || height !== 1000) throw new Error(`a39 capture expects native 1280x1000 camera (SSAA4 -> 5120 hires), got ${width}x${height} — refusing`);
const cameraOverride = { position: cam.position, target: cam.target, up: cam.up, vfovDeg: cam.vfovDeg, width, height, near: cam.near, far: cam.far };

const server = await spawnPortlessDevServer({ filter: "@openclinxr/ui-xr", cwd: W, readyTimeoutMs: 180_000 });
const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const manifest: Record<string, unknown> = { slug, label, glb: GLB, camName: CAMNAME, canonicalUrl: CANONICAL_URL, passes: PASSES, haloNativePx: HALO, regionsNative: REGIONS[slug], scale: 4, files: {} as Record<string, unknown> };
try {
  const outDir = path.join(outRoot, `cap-a39-${label}-${slug}-${CAMNAME}`);
  await mkdir(outDir, { recursive: true });
  const spec: Record<string, unknown> = {
    subjectId: `a39-${label}-${slug}`, subjectKind: "glb",
    bodyGlb: `generated-humanoids/${GLB}`, skinShadeLoader: true, cameraOverride,
    rigOverride: { hdri: { url: HDRI, rotationYDeg: 0, intensity: 1, background: true } },
    strandHair: true,
    parity: { toneMapping: "AgX", exposure: 1, aa: "ssaa", ssaa: { scale: 4, filter: "gauss15" } },
    advancedHair: {
      canonicalUrl: CANONICAL_URL,
      envSampleCount: 1024, envScrambleSeed: 0, lobeSampleCount: 128,
      hideBody: true, blackBackground: true, selfShadow: true, transmission: true,
      transportMode: "geometric", transportReconstructionMode: "single10",
      directExtinctionMode: "scalar", a39Mode: 0, a39Channel: 0,
      transportGroomMatrix: TRANSPORT_GROOM,
    },
  };
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  page.on("pageerror", (e: Error) => console.log("pageerror", e.message.slice(0, 800)));
  page.on("console", (m: { type: () => string; text: () => string }) => { if (m.type() === "error" || /shader|THREE.WebGLProgram|advanced|a39/i.test(m.text())) console.log("console", m.type(), m.text().slice(0, 900)); });
  try {
    const qs = new URLSearchParams({ subject: JSON.stringify(spec) });
    qs.set("hair", "strand"); qs.set("openclinxrDeterministicCapture", "1");
    const url = `${server.url}isolated-subject.html?${qs.toString()}`;
    console.log("goto a39", slug, label);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await page.waitForFunction("(()=>{const e=window.__openClinXrIsolatedSubjectEvidence;return e&&e.parity})()", undefined, { timeout: 600_000 });
    console.log("evidence ready a39", slug);
    const evidence = await page.evaluate(`window.__openClinXrIsolatedSubjectEvidence`);
    await writeFile(path.join(outDir, `a39-${label}-${slug}-evidence.json`), JSON.stringify(evidence, null, 1));
    const adv = (evidence as Record<string, unknown>)?.parity as Record<string, unknown> | undefined;
    const advHair = (adv?.advancedHair ?? {}) as Record<string, unknown>;
    if (advHair.childCount !== 40000) throw new Error(`a39 evidence childCount ${String(advHair.childCount)} — refusing`);
    (manifest as Record<string, unknown>)["advancedHair"] = advHair;
    const files = (manifest as Record<string, { files: Record<string, unknown> }>).files;
    // Resume support: merge any previous manifest's file entries (from a
    // crashed run) so subset reruns do not drop earlier passes.
    try {
      const prev = JSON.parse(await readFile(path.join(outDir, `a39-${label}-${slug}-manifest.json`), "utf8")) as { files?: Record<string, unknown> };
      if (prev.files) Object.assign(files, prev.files);
    } catch { /* first run */ }
    for (const pass of PASSES) {
      const def = PASS_DEFS[pass] as { mode: number; channel: number };
      const t0 = Date.now();
      const setRes: unknown = await page.evaluate(`(()=>{const root=window.__openClinXrIsolatedSceneRoot;const top=root.parent??root;let n=0,seenMode=-1,seenCh=-1;top.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uA39Mode){o.material.uniforms.uA39Mode.value=${def.mode};o.material.uniforms.uA39Channel.value=${def.channel};seenMode=o.material.uniforms.uA39Mode.value;seenCh=o.material.uniforms.uA39Channel.value;n++}});return{n,seenMode,seenCh}})()`);
      console.log("a39 pass set", pass, JSON.stringify(setRes));
      if ((setRes as { n?: number })?.n !== 1) throw new Error(`a39 pass ${pass}: expected exactly 1 advanced mesh, got ${JSON.stringify(setRes)} — refusing`);
      for (const [region, box] of Object.entries(REGIONS[slug] as Record<string, [number, number, number, number]>)) {
        const [x0, x1, y0, y1] = box;
        const hx = (x0 - HALO) * 4, hy = (y0 - HALO) * 4, hw = (x1 - x0 + HALO * 2) * 4, hh = (y1 - y0 + HALO * 2) * 4;
        const crop = await page.evaluate(`window.__openClinXrA39HiCrop(${hx},${hy},${hw},${hh})`) as { width: number; height: number; b64: string; byteLength: number } | null;
        if (!crop) throw new Error(`a39 hires crop unavailable pass ${pass} region ${region} — refusing`);
        const bytes = Buffer.from(crop.b64, "base64");
        if (bytes.byteLength !== crop.byteLength || bytes.byteLength !== crop.width * crop.height * 16) throw new Error(`a39 crop byte mismatch ${pass} ${region}`);
        const fname = `${pass}-${region}.f32bin`;
        await writeFile(path.join(outDir, fname), bytes);
        const sha = createHash("sha256").update(bytes).digest("hex");
        files[fname] = { pass, region, hiresRectTopOrigin: [hx, hy, hx + hw, hy + hh], width: crop.width, height: crop.height, sha256: sha, bytes: bytes.byteLength };
        console.log("a39 crop", pass, region, crop.width, crop.height, `${Date.now() - t0}ms`);
        if (pass === "id") {
          const arr = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
          let occ = 0;
          for (let i = 0; i < arr.length; i += 4) if ((arr[i] as number) > 0.5) occ++;
          console.log("a39 id occupancy", region, occ, "/", arr.length / 4);
          if (occ === 0) throw new Error(`a39 id pass zero occupancy in ${region} — float hires target broken? refusing`);
          (files[fname] as Record<string, unknown>)["occupiedPx"] = occ;
        }
      }
      console.log("a39 pass done", pass, `${Date.now() - t0}ms`);
      await writeFile(path.join(outDir, `a39-${label}-${slug}-manifest.json`), JSON.stringify(manifest, null, 1));
    }
    await writeFile(path.join(outDir, `a39-${label}-${slug}-manifest.json`), JSON.stringify(manifest, null, 1));
    console.log("A39_ALL_DONE", slug, label);
  } finally {
    await page.close();
  }
} finally {
  await browser.close();
  await stopPortlessDevServer(server.proc);
}
