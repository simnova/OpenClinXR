// A25 parity capture driver: based on the A24 driver, plus the stratified
// HDRI sampler seed (A25_ENV_SEED) and the matched-bundle fixture controls
// (A25_BUNDLE_FIXTURE=1 hides the body and installs the neutral backing
// plane). Advanced three modes over one frozen canonical geometry (shared
// fibre material resolved in-page from the served strand-hair.json
// attachment — NO colour env/override on the grading path), plus
// scene-linear half-float frame export (the native SSAA reconstruction
// target before the AgX screen pass) for matched coverage/photometry
// against the Cycles EXR. Modes: advanced | advanced-mask |
// advanced-noshadow | advanced-notrans | advanced-env<N> |
// advanced-noshadow-env<N> | advanced-notrans-env<N> | advanced-reverse
// (bundle adds A24_FIBRE_RECORD=<record.json> for synthetic fixtures;
// A25_FIBRE_RECORD accepted as alias).
// Usage: ISO_CAMJSON=$E/cameras-<slug>.json A24_MODE=advanced \
//   A24_CANONICAL_URL=/generated-humanoids/a24-canonical-nurse.bin \
//   tsx parity-capture-a25.mts <glb> <outRoot> <label> <camsCsv>
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const W = process.cwd();
const { chromium } = await import(path.join(W, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));
const { spawnPortlessDevServer, stopPortlessDevServer } = await import(path.join(W, "tools/openclinxr/evidence/lib/portless-server.ts"));

const [glb = "", outRoot = "", label = "", camsCsv = ""] = process.argv.slice(2);
if (!glb.endsWith(".glb") || !outRoot || !label || !camsCsv) throw new Error("usage: parity-capture-a22.mts <glb> <outRoot> <label> <camsCsv>");
const HDRI = "/cagematch/kevin-parity/studio_small_09_2k.hdr";
const camJsonPath = process.env.ISO_CAMJSON || "";
if (!camJsonPath) throw new Error("ISO_CAMJSON required");
const MODE = process.env.A24_MODE || "advanced";
const CANONICAL_URL = process.env.A24_CANONICAL_URL || process.env.A23_CANONICAL_URL || "";
if (MODE.startsWith("advanced") && !CANONICAL_URL) throw new Error("A24_CANONICAL_URL required for advanced modes");
// A24: colour overrides are refused on the grading path (the in-page resolver
// is the only pigment source). Bundle fixtures pass a validated record file.
if (process.env.A24_COLOR || process.env.A25_COLOR || process.env.A23_COLOR || process.env.A22_COLOR) {
  throw new Error("A25 colour env override refused — grading path resolves pigment from strand-hair.json");
}
const FIBRE_RECORD_PATH = process.env.A24_FIBRE_RECORD || process.env.A25_FIBRE_RECORD || "";
const ENV_SEED = process.env.A25_ENV_SEED ? parseInt(process.env.A25_ENV_SEED, 10) : 0;
if (!Number.isInteger(ENV_SEED) || ENV_SEED < 0) throw new Error("A25_ENV_SEED must be a non-negative integer");
const LOBE_COUNT = process.env.A25_LOBE_COUNT ? parseInt(process.env.A25_LOBE_COUNT, 10) : 0;
if (!Number.isInteger(LOBE_COUNT) || LOBE_COUNT < 0) throw new Error("A25_LOBE_COUNT must be a non-negative integer");
// A31: transport mode tokens in MODE (a31combined|a31secondary|a31geometric|a31forward).
const TRANSPORT_MODE: string | undefined = MODE.includes("a31combined") ? "combined"
  : MODE.includes("a31secondary") ? "secondary-only"
  : MODE.includes("a31geometric") ? "geometric"
  : MODE.includes("a31forward") ? "forward" : undefined;
// A37: named reconstruction mode via env (fail closed on unknown values).
const TRANSPORT_GRID_RAW = process.env.A37_TRANSPORT_GRID || "";
const TRANSPORT_GRID: string | undefined = TRANSPORT_GRID_RAW === "" ? undefined
  : (["single10", "single5", "phase8"].includes(TRANSPORT_GRID_RAW) ? TRANSPORT_GRID_RAW : (() => { throw new Error(`A37_TRANSPORT_GRID=${TRANSPORT_GRID_RAW} unsupported (single10|single5|phase8) — refusing`); })());
const TRANSPORT_ANCHOR_RAW = process.env.A37_TRANSPORT_ANCHOR_MM || "";
const TRANSPORT_ANCHOR: [number, number, number] | undefined = TRANSPORT_ANCHOR_RAW === "" ? undefined
  : (() => {
    const parts = TRANSPORT_ANCHOR_RAW.split(",").map((v: string) => Number(v.trim()));
    if (parts.length !== 3 || parts.some((v: number) => !Number.isFinite(v))) throw new Error(`A37_TRANSPORT_ANCHOR_MM=${TRANSPORT_ANCHOR_RAW} needs x,y,z mm — refusing`);
    return [parts[0]! / 1000, parts[1]! / 1000, parts[2]! / 1000] as [number, number, number];
  })();
if (TRANSPORT_ANCHOR && TRANSPORT_GRID !== "phase8") throw new Error("A37_TRANSPORT_ANCHOR_MM requires A37_TRANSPORT_GRID=phase8 — refusing");
// A38: direct-extinction diagnostic (fail closed on unknown values).
const DIRECT_RAW = process.env.A38_DIRECT_EXTINCTION || "";
const DIRECT_MODE: string | undefined = DIRECT_RAW === "" ? undefined
  : (["scalar", "projected4"].includes(DIRECT_RAW) ? DIRECT_RAW : (() => { throw new Error(`A38_DIRECT_EXTINCTION=${DIRECT_RAW} unsupported (scalar|projected4) — refusing`); })());
if (DIRECT_MODE === "projected4" && TRANSPORT_GRID === "phase8") throw new Error("A38 projected4 with A37 phase8 secondary is not a registered A38 configuration — refusing (single10 only)");
const BUNDLE_FIXTURE = process.env.A25_BUNDLE_FIXTURE === "1";
const HIDE_BODY_ONLY = process.env.A27_HIDE_BODY_ONLY === "1";
const BLACK_BG = process.env.A27_BLACK_BG === "1";
const fibreRecord = FIBRE_RECORD_PATH ? JSON.parse(await readFile(FIBRE_RECORD_PATH, "utf8")) : null;
const RELATIVE_CAMERAS = process.env.A27_RELATIVE_JSON ? JSON.parse(await readFile(process.env.A27_RELATIVE_JSON, "utf8")) : null;
// A28: frozen clinic-frame replay record (guidesUrl/sha1/groomMatrixWorld/capsulesPacked).
const CLINIC_REPLAY = process.env.A28_CLINIC_REPLAY_JSON ? JSON.parse(await readFile(process.env.A28_CLINIC_REPLAY_JSON, "utf8")) : null;
// A34: frozen groom matrix for the harness transport frame (guides-clinic.json
// shape {capsulesInfo:{groomMatrixWorld}} or {groomMatrixWorld:[...]}).
const GROOM_JSON = process.env.A34_GROOM_JSON ? JSON.parse(await readFile(process.env.A34_GROOM_JSON, "utf8")) : null;
const TRANSPORT_GROOM: number[] | null = GROOM_JSON ? (GROOM_JSON.capsulesInfo?.groomMatrixWorld ?? GROOM_JSON.groomMatrixWorld ?? null) : null;
if (MODE.startsWith("advanced") && process.env.A34_REQUIRE_GROOM === "1" && !TRANSPORT_GROOM) {
  throw new Error("A34_REQUIRE_GROOM=1 but A34_GROOM_JSON has no groomMatrixWorld — refusing unframed harness capture");
}
const camData = JSON.parse(await readFile(camJsonPath, "utf8"));
const camList = camsCsv.split(",").map((s: string) => s.trim()).filter(Boolean);

const server = await spawnPortlessDevServer({ filter: "@openclinxr/ui-xr", cwd: W, readyTimeoutMs: 180_000 });
const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
try {
  for (const camName of camList) {
    const cam = camData.cameras[camName];
    if (!cam) throw new Error(`no camera ${camName} in ${camJsonPath}`);
    const cameraOverride = {
      position: cam.position, target: cam.target, up: cam.up,
      vfovDeg: cam.vfovDeg, width: cam.resolution[0], height: cam.resolution[1], near: cam.near, far: cam.far,
    };
    const [width, height] = cam.resolution;
    const tag = `${label}-${camName}`;
    const outDir = path.join(outRoot, `cap-${tag}`);
    await mkdir(outDir, { recursive: true });
    await writeFile(path.join(outDir, `camera-${camName}.json`), JSON.stringify({ glb, mode: MODE, cameraOverride, transportGrid: TRANSPORT_GRID ?? null, transportAnchorMm: TRANSPORT_ANCHOR_RAW || null, directExtinction: DIRECT_MODE ?? null }, null, 1));
    const isCalib = MODE.startsWith("calib");
    const spec: Record<string, unknown> = {
      subjectId: `a24-${label}`, subjectKind: "glb",
      bodyGlb: `generated-humanoids/${glb}`, skinShadeLoader: true, cameraOverride,
      rigOverride: { hdri: { url: HDRI, rotationYDeg: 0, intensity: 1, background: true } },
      strandHair: !isCalib,
    };
    if (MODE === "calib-card") {
      spec["swatchCard"] = { sizeM: 0.35, color: "#ffffff" };
      spec["parity"] = { toneMapping: "AgX", exposure: 1, aa: "ssaa", ssaa: { scale: 4, filter: "gauss15" } };
    } else if (MODE === "calib-spheres") {
      // chromeSphere centres in three space: target toward camera 0.10 m,
      // +/- camera-right 0.14 m (chrome camera-left), radius 0.035 m.
      const fwd = cam.target.map((v: number, i: number) => v - cam.position[i]);
      const fl = Math.hypot(...fwd); const f = fwd.map((v: number) => v / fl);
      const upv = cam.up ?? [0, 1, 0];
      let right = [f[1] * upv[2] - f[2] * upv[1], f[2] * upv[0] - f[0] * upv[2], f[0] * upv[1] - f[1] * upv[0]];
      const rl = Math.hypot(...right); right = right.map((v: number) => v / rl);
      const base = cam.target.map((v: number, i: number) => v - f[i] * 0.1);
      const chrome = base.map((v: number, i: number) => v - right[i] * 0.14);
      const grey = base.map((v: number, i: number) => v + right[i] * 0.14);
      spec["calib"] = { spheres: { radiusM: 0.035, chromeCenter: chrome, greyCenter: grey } };
      spec["parity"] = { toneMapping: "AgX", exposure: 1 };
      await writeFile(path.join(outDir, `calib-${camName}.json`), JSON.stringify({ radiusM: 0.035, chromeCenter: chrome, greyCenter: grey, cameraOverride }, null, 1));
    }
    if (MODE === "legacy-mask") {
      // Shipped strand flat-ID mask (parity mask mode refuses HDRI/parity).
      spec["masks"] = true;
      delete spec["rigOverride"];
    } else if (MODE === "legacy") {
      spec["parity"] = { toneMapping: "ACESFilmic", exposure: 1 };
    } else if (MODE.startsWith("appadvanced") || MODE.startsWith("appmask")) {
      // A27: REAL app branch (createStrandHair advanced + HDRI env) in the lab.
      spec["parity"] = { toneMapping: "AgX", exposure: 1, aa: "ssaa", ssaa: { scale: 4, filter: "gauss15" } };
      const appHead = {
        ...(() => { const m = /env(\d+)/.exec(MODE); return m ? { envSampleCount: parseInt(m[1] as string, 10) } : {}; })(),
        envScrambleSeed: ENV_SEED,
        lobeSampleCount: LOBE_COUNT,
        selfShadow: !MODE.includes("noshadow"),
        transmission: !MODE.includes("notrans"),
        clusterVisibility: MODE.includes("cluster"),
        ...(TRANSPORT_MODE ? { transportMode: TRANSPORT_MODE } : {}),
        ...(TRANSPORT_GRID ? { transportReconstructionMode: TRANSPORT_GRID } : {}),
        ...(TRANSPORT_ANCHOR ? { transportPhaseAnchorShiftM: TRANSPORT_ANCHOR } : {}),
        ...(DIRECT_MODE ? { directExtinctionMode: DIRECT_MODE } : {}),
        hideBody: HIDE_BODY_ONLY || BUNDLE_FIXTURE,
        blackBackground: BLACK_BG,
        freezeGuides: true,
      };
      if (CLINIC_REPLAY) {
        // A28: replay the actual frozen clinic snapshot under the clinic
        // cameraOverride record from ISO_CAMJSON — no lab settle, no
        // camera transplant.
        if (!CLINIC_REPLAY.guidesUrl || !CLINIC_REPLAY.guidesSha1 || !CLINIC_REPLAY.groomMatrixWorld || !CLINIC_REPLAY.capsulesPacked) {
          throw new Error("A28_CLINIC_REPLAY_JSON missing guidesUrl/guidesSha1/groomMatrixWorld/capsulesPacked — refusing");
        }
        spec["appAdvancedHair"] = { ...appHead, clinicReplay: CLINIC_REPLAY };
      } else {
        const rel = RELATIVE_CAMERAS?.[camName];
        if (!rel?.boneMatrix || !rel?.camMatrix) throw new Error(`A27_RELATIVE_JSON has no bone/cam matrix for ${camName} — refusing unregistered app capture`);
        spec["appAdvancedHair"] = { ...appHead, cameraRelative: { clinicBoneMatrix: rel.boneMatrix, clinicCameraMatrix: rel.camMatrix } };
      }
    } else if (MODE.startsWith("advanced")) {
      spec["parity"] = { toneMapping: "AgX", exposure: 1, aa: "ssaa", ssaa: { scale: 4, filter: "gauss15" } };
      spec["advancedHair"] = {
        canonicalUrl: CANONICAL_URL,
        ...(fibreRecord ? { fibreMaterial: fibreRecord } : {}),
        ...(() => { const m = /env(\d+)/.exec(MODE); return m ? { envSampleCount: parseInt(m[1] as string, 10) } : {}; })(),
        envScrambleSeed: ENV_SEED,
        lobeSampleCount: LOBE_COUNT,
        ...(HIDE_BODY_ONLY ? { hideBody: true } : BUNDLE_FIXTURE ? { hideBody: true, backingPlane: { center: [0, 0, -0.016], size: 0.4 } } : {}),
        ...(BLACK_BG ? { blackBackground: true } : {}),
        selfShadow: !MODE.includes("noshadow"),
        transmission: !MODE.includes("notrans"),
        geometricVisibility: MODE.includes("geometric"),
        ...(TRANSPORT_MODE ? { transportMode: TRANSPORT_MODE } : {}),
        ...(TRANSPORT_GRID ? { transportReconstructionMode: TRANSPORT_GRID } : {}),
        ...(TRANSPORT_ANCHOR ? { transportPhaseAnchorShiftM: TRANSPORT_ANCHOR } : {}),
        ...(DIRECT_MODE ? { directExtinctionMode: DIRECT_MODE } : {}),
        odViewDebug: MODE.includes("odprobe"),
        flatHair: MODE.includes("mask"),
        reverseOrder: MODE.includes("reverse"),
        ...(TRANSPORT_GROOM ? { transportGroomMatrix: TRANSPORT_GROOM } : {}),
      };
    }
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.on("pageerror", (e: Error) => console.log("pageerror", e.message.slice(0, 800)));
    page.on("console", (m: { type: () => string; text: () => string }) => { if (m.type() === "error" || /strand|shader|THREE.WebGLProgram|advanced/i.test(m.text())) console.log("console", m.type(), m.text().slice(0, 900)); });
    try {
      const qs = new URLSearchParams({ subject: JSON.stringify(spec) });
      qs.set("hair", "strand"); qs.set("openclinxrDeterministicCapture", "1");
      const url = `${server.url}isolated-subject.html?${qs.toString()}`;
      console.log("goto", tag, MODE);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120_000 });
      await page.waitForFunction("(()=>{const e=window.__openClinXrIsolatedSubjectEvidence;return e&&e.parity})()", undefined, { timeout: 600_000 });
      console.log("evidence ready", tag);
      if (!isCalib) {
      const guideInfo: unknown = await page.evaluate(`(async()=>{
        const root=window.__openClinXrIsolatedSceneRoot; let strand=null; root.traverse(o=>{if(o.name==="strand_hair")strand=o});
        if(!strand) return {error:"no strand_hair"};
        let mesh=null; strand.traverse(o=>{if(!mesh&&o.isMesh&&o.material?.uniforms?.uGuideTex)mesh=o});
        if(!mesh) return {error:"no guide mesh"};
        const tex=mesh.material.uniforms.uGuideTex.value; const data=tex.image.data;
        const bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
        const dig=await crypto.subtle.digest('SHA-1',bytes); const sha=Array.from(new Uint8Array(dig)).map(b=>b.toString(16).padStart(2,'0')).join('');
        const lods=[]; strand.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uGuideTex)lods.push({visible:o.visible,instanceCount:o.geometry.instanceCount})});
        const u=mesh.material.uniforms;
        strand.updateWorldMatrix(true,false);
        const capCount=u.uBodyCapsuleCount?.value??0;
        const capA=(u.uBodyCapsuleA?.value||[]).map(v=>v.toArray());
        const capB=(u.uBodyCapsuleB?.value||[]).map(v=>v.toArray());
        const capsules=[]; for(let i=0;i<capCount;i++){capsules.push(capA[i][0],capA[i][1],capA[i][2],capB[i][0],capB[i][1],capB[i][2],capA[i][3])}
        const capsulesInfo={count:capCount,packed:capsules,rawA:capA,rawB:capB,bodyProjection:(u.uBodyProjection?.value??null),groomMatrixWorld:Array.from(strand.matrixWorld.elements),guideTexWidth:tex.image.width,guideTexHeight:tex.image.height,skinBindingStats:(strand.userData?.skinBindingStats??null)};
        let directB64=""; for(let i=0;i<bytes.length;i+=32766){directB64+=btoa(String.fromCharCode(...bytes.subarray(i,i+32766)))}
        return {sha1:sha,width:tex.image.width,height:tex.image.height,byteLength:bytes.byteLength,lods,capsulesInfo,directB64,labExport:window.__openClinXrStrandGuideExport?{sha1:window.__openClinXrStrandGuideExport.sha1,shownLod:window.__openClinXrStrandGuideExport.shownLod,b64:window.__openClinXrStrandGuideExport.b64}:null};
      })()`);
      console.log("guide", tag, JSON.stringify(guideInfo).slice(0, 600));
      if ((guideInfo as { error?: string }).error) throw new Error((guideInfo as { error: string }).error);
      const gi = guideInfo as { sha1: string; byteLength: number; directB64?: string; labExport?: { sha1: string; b64: string } | null };
      // Settled (lab, at 200x50ms) vs post-finalize (direct, after driven
      // advance frames): canonical freezes the SETTLED texture (brief S1.1);
      // drift to the rendered legacy frame is measured and recorded.
      let drift: Record<string, number> | null = null;
      if (gi.labExport?.b64 && gi.directB64) {
        const settled = Buffer.from(gi.labExport.b64, "base64");
        const post = Buffer.from(gi.directB64, "base64");
        const shaSettled = createHash("sha1").update(settled).digest("hex");
        const shaPost = createHash("sha1").update(post).digest("hex");
        if (shaSettled !== gi.labExport.sha1) throw new Error(`lab guide export decode mismatch ${tag} (settled sha ${shaSettled})`);
        if (shaPost !== gi.sha1 || post.length !== gi.byteLength) throw new Error(`direct guide decode mismatch ${tag}`);
        const a = new Float32Array(settled.buffer, settled.byteOffset, settled.byteLength / 4);
        const b = new Float32Array(post.buffer, post.byteOffset, post.byteLength / 4);
        let sum = 0, mx = 0;
        for (let i = 0; i < a.length; i += 4) {
          const d = Math.hypot((b[i] as number) - (a[i] as number), (b[i + 1] as number) - (a[i + 1] as number), (b[i + 2] as number) - (a[i + 2] as number));
          sum += d; mx = Math.max(mx, d);
        }
        drift = { meanM: sum / (a.length / 4), maxM: mx };
        console.log("guide drift settled->postfinal", tag, JSON.stringify(drift), "settledSha", shaSettled.slice(0, 12), "postSha", shaPost.slice(0, 12));
        await writeFile(path.join(outDir, `guides-settled-${tag}.bin`), settled);
        await writeFile(path.join(outDir, `guides-postfinal-${tag}.bin`), post);
        await writeFile(path.join(outDir, `guides-${tag}.bin`), settled);
      }
      const giCopy = { ...(gi as object), directB64: undefined, labExport: gi.labExport ? { sha1: gi.labExport.sha1 } : null, driftSettledToPostfinal: drift };
      await writeFile(path.join(outDir, `guides-${tag}.json`), JSON.stringify(giCopy, null, 1));
      }
      const evidence = await page.evaluate(`window.__openClinXrIsolatedSubjectEvidence`);
      const appAdv: unknown = await page.evaluate(`window.__openClinXrAppAdvancedHair ?? null`);
      if (appAdv) (evidence as Record<string, unknown>)["appAdvancedHair"] = appAdv;
      const appDraw: unknown = await page.evaluate(`window.__openClinXrAppAdvancedHairDraw ?? null`);
      if (appDraw) (evidence as Record<string, unknown>)["appAdvancedHairDraw"] = appDraw;
      await writeFile(path.join(outDir, `${tag}-evidence.json`), JSON.stringify(evidence, null, 1));
      if (MODE.startsWith("appmask")) {
        const maskSet: unknown = await page.evaluate(`(()=>{const root=window.__openClinXrIsolatedSceneRoot;let seen=-1,n=0;root.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uDebugModeAdv){o.material.uniforms.uDebugModeAdv.value=11;seen=o.material.uniforms.uDebugModeAdv.value;n++}});window.__openClinXrIsolatedRenderFrame?.();let seen2=-1;root.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uDebugModeAdv)seen2=o.material.uniforms.uDebugModeAdv.value});return{seen,seenAfterRender:seen2,n}})()`);
        console.log("appmask dbg11 set", tag, JSON.stringify(maskSet));
      }
      if (MODE.includes("odprobe")) {
        // A31 S1 GPU OD probe: runtime debug mode 5 = 1-exp(-advOd(view)*0.35).
        await page.evaluate(`(()=>{const root=window.__openClinXrIsolatedSceneRoot;root.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uDebugModeAdv)o.material.uniforms.uDebugModeAdv.value=5})})()`);
      }
      if (MODE.includes("oddirprobe")) {
        await page.evaluate(`(()=>{const root=window.__openClinXrIsolatedSceneRoot;const top=root.parent??root;top.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uDebugModeAdv)o.material.uniforms.uDebugModeAdv.value=18})})()`);
      }
      if (MODE.includes("odraw3probe")) {
        const od3Set: unknown = await page.evaluate(`(()=>{const root=window.__openClinXrIsolatedSceneRoot;const top=root.parent??root;let seen=-1;top.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uDebugModeAdv){o.material.uniforms.uDebugModeAdv.value=17; seen=o.material.uniforms.uDebugModeAdv.value} if(o.isMesh&&o.material?.uniforms?.uOdRawDebug)o.material.uniforms.uOdRawDebug.value=2});window.__openClinXrIsolatedRenderFrame?.();let seenAfter=-1;top.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uDebugModeAdv)seenAfter=o.material.uniforms.uDebugModeAdv.value});window.__openClinXrIsolatedRenderFrame?.();return{seen,seenAfterRender:seenAfter}})()`);
        console.log("odraw3probe uniforms set", tag, JSON.stringify(od3Set));
      }
      if (MODE.includes("odrawprobe") && !MODE.includes("odraw3probe")) {
        // A33 B2 raw cluster OD: runtime dbg16 / harness uOdRawDebug output
        // RGBA = raw OD toward cluster dirs 0..3 before attenuation.
        // A35: mirror the odraw3probe render-on-set step — without forced
        // renders after setting dbg16, the nurse runtime capture read back
        // the stale combined-beauty frame (bit-identical halfbin, A35 defect).
        const odRawSet: unknown = await page.evaluate(`(()=>{const root=window.__openClinXrIsolatedSceneRoot;const top=root.parent??root;let seen=-1,dbg=-1,seenMode=-1;top.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uDebugModeAdv){o.material.uniforms.uDebugModeAdv.value=16; seenMode=o.material.uniforms.uDebugModeAdv.value;} if(o.isMesh&&o.material?.uniforms?.uOdRawDebug){o.material.uniforms.uOdRawDebug.value=1; seen=o.material.uniforms.uOdRawDebug.value; dbg=o.material.uniforms.uOdStepFraction?.value??-1}});window.__openClinXrIsolatedRenderFrame?.();let seenAfter=-1;top.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uDebugModeAdv)seenAfter=o.material.uniforms.uDebugModeAdv.value});window.__openClinXrIsolatedRenderFrame?.();return{seen,stepFraction:dbg,seenMode,seenAfterRender:seenAfter}})()`);
        console.log("odrawprobe uniforms set", tag, JSON.stringify(odRawSet));
        if ((odRawSet as { seenAfterRender?: number })?.seenAfterRender !== 16) throw new Error(`odrawprobe dbg16 not set/verified for ${tag} — refusing stale capture`);
      }
      if (MODE.startsWith("advanced") || MODE.startsWith("appadvanced") || MODE.startsWith("appmask") || MODE === "calib-card") {
        // A23: scene-linear half frame (pre-AgX native reconstruction target).
        const linear = await page.evaluate(`(()=>{
          const render = window.__openClinXrIsolatedRenderFrame;
          if (render) render();
          const fn = window.__openClinXrParityLinearHalfFrame;
          return fn ? fn() : null;
        })()`) as { width: number; height: number; b64: string; byteLength: number } | null;
        if (!linear) throw new Error(`linear half frame unavailable for ${tag} — refusing display-space-only evidence`);
        const bytes = Buffer.from(linear.b64, "base64");
        if (bytes.byteLength !== linear.byteLength) throw new Error(`linear frame byte mismatch ${tag}: ${bytes.byteLength} != ${linear.byteLength}`);
        await writeFile(path.join(outDir, `linear-${tag}.halfbin`), bytes);
        await writeFile(path.join(outDir, `linear-${tag}.json`), JSON.stringify({ width: linear.width, height: linear.height, byteLength: linear.byteLength, format: "RGBA half-float bits, top-origin rows, scene-linear pre-AgX", sha256: createHash("sha256").update(bytes).digest("hex") }, null, 1));
        console.log("linear", tag, linear.width, linear.height, linear.byteLength);
        if (MODE.startsWith("appmask") || MODE.includes("odprobe")) {
          await page.evaluate(`(()=>{const root=window.__openClinXrIsolatedSceneRoot;root.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uDebugModeAdv)o.material.uniforms.uDebugModeAdv.value=0; if(o.isMesh&&o.material?.uniforms?.uOdRawDebug)o.material.uniforms.uOdRawDebug.value=0});window.__openClinXrIsolatedRenderFrame?.()})()`);
        }
      }
      console.log("parity", tag, JSON.stringify({ pipeline: evidence?.parity?.pipeline, advancedHair: evidence?.parity?.advancedHair?.childCount ?? null, strand: evidence?.parity?.strandHair?.shownLod ?? null }));
      const canvas = page.locator("#isolated-subject-capture-canvas");
      if ((await canvas.count()) === 0) throw new Error("capture canvas missing");
      await canvas.screenshot({ path: path.join(outDir, `${tag}.png`) });
      console.log("DONE", tag);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  await stopPortlessDevServer(server.proc);
}
console.log("A25_ALL_DONE", label, MODE);
