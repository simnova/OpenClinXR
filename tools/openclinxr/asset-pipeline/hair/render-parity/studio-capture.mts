// Studio capture: isolated-subject lab frames of one GLB against the studio
// HDRI, at cameras from a JSON file. Modes (CAPTURE_MODE, default legacy):
//   legacy          shipped strand groom, shipped default (legacy) shading
//   legacy-mask     shipped groom flat-ID mask (no HDRI rig)
//   advanced[-mask|-noshadow|-notrans][-env<N>]
//                   canonical geometry with the advanced fibre material;
//                   needs CAPTURE_CANONICAL_URL (served .bin path)
//   appadvanced[-noshadow|-notrans|-cluster][-env<N>]
//   appmask[-env<N>]  the real app strand branch in the lab; needs either
//                   CAPTURE_CLINIC_REPLAY_JSON (frozen clinic snapshot) or
//                   CAPTURE_RELATIVE_JSON (per-camera bone/camera matrices)
// Advanced/app modes also export the scene-linear half-float frame
// (linear-<tag>.halfbin) used for coverage/photometry against Cycles.
// CAPTURE_HIDE_BODY=1 / CAPTURE_BLACK_BG=1 give hair-only controlled frames.
// CAPTURE_CALIB=1 adds the chrome/grey calib spheres for this camera
// (calibSpheres from @openclinxr/station-render-parity) to beauty-mode specs.
// Usage: CAPTURE_CAMJSON=cameras.json CAPTURE_MODE=legacy \
//   tsx studio-capture.mts <glb> <outRoot> <label> <camsCsv>
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildSpec, calibSpheres, loadCameras, withPortlessServer } from "@openclinxr/station-render-parity";
import type { CameraRec, SubjectSpec, Vec3 } from "@openclinxr/station-render-parity";

const [glb = "", outRoot = "", label = "", camsCsv = ""] = process.argv.slice(2);
const MODE = process.env.CAPTURE_MODE || process.env.A24_MODE || "legacy";
const HDRI = "/cagematch/kevin-parity/studio_small_09_2k.hdr";
const camJsonPath = process.env.CAPTURE_CAMJSON || process.env.ISO_CAMJSON || "";
const CANONICAL_URL = process.env.CAPTURE_CANONICAL_URL || process.env.A24_CANONICAL_URL || process.env.A23_CANONICAL_URL || "";
const ENV_SEED = process.env.CAPTURE_ENV_SEED || process.env.A25_ENV_SEED ? parseInt(process.env.CAPTURE_ENV_SEED || process.env.A25_ENV_SEED || "0", 10) : 0;
const LOBE_COUNT = process.env.CAPTURE_LOBE_COUNT || process.env.A25_LOBE_COUNT ? parseInt(process.env.CAPTURE_LOBE_COUNT || process.env.A25_LOBE_COUNT || "0", 10) : 0;
const HIDE_BODY_ONLY = process.env.CAPTURE_HIDE_BODY === "1" || process.env.A27_HIDE_BODY_ONLY === "1";
const BLACK_BG = process.env.CAPTURE_BLACK_BG === "1" || process.env.A27_BLACK_BG === "1";
const CALIB = process.env.CAPTURE_CALIB === "1";
const KNOWN_MODES = ["legacy", "legacy-mask"];
const isAdvanced = MODE.startsWith("advanced");
const isApp = MODE.startsWith("appadvanced") || MODE.startsWith("appmask");
if (!glb.endsWith(".glb") || !outRoot || !label || !camsCsv || (!KNOWN_MODES.includes(MODE) && !isAdvanced && !isApp)) {
  console.error(`usage: studio-capture.mts <glb> <outRoot> <label> <camsCsv> (CAPTURE_CAMJSON required, CAPTURE_MODE=${MODE})`);
  process.exit(2);
}
if (!camJsonPath || !existsSync(camJsonPath)) { console.error(`CAPTURE_CAMJSON required and must exist: ${camJsonPath}`); process.exit(2); }
// Colour overrides are refused on the grading path: the in-page resolver is
// the only pigment source (served strand-hair.json attachment).
if (process.env.CAPTURE_COLOR || process.env.A24_COLOR || process.env.A25_COLOR || process.env.A23_COLOR || process.env.A22_COLOR) {
  console.error("colour env override refused — grading path resolves pigment from strand-hair.json");
  process.exit(2);
}
if (isAdvanced && !CANONICAL_URL) { console.error("CAPTURE_CANONICAL_URL required for advanced modes"); process.exit(2); }
if (!Number.isInteger(ENV_SEED) || ENV_SEED < 0) { console.error("CAPTURE_ENV_SEED must be a non-negative integer"); process.exit(2); }
if (!Number.isInteger(LOBE_COUNT) || LOBE_COUNT < 0) { console.error("CAPTURE_LOBE_COUNT must be a non-negative integer"); process.exit(2); }
const RELATIVE_PATH = process.env.CAPTURE_RELATIVE_JSON || process.env.A27_RELATIVE_JSON || "";
const REPLAY_PATH = process.env.CAPTURE_CLINIC_REPLAY_JSON || process.env.A28_CLINIC_REPLAY_JSON || "";
if (RELATIVE_PATH && !existsSync(RELATIVE_PATH)) { console.error(`CAPTURE_RELATIVE_JSON missing: ${RELATIVE_PATH}`); process.exit(2); }
if (REPLAY_PATH && !existsSync(REPLAY_PATH)) { console.error(`CAPTURE_CLINIC_REPLAY_JSON missing: ${REPLAY_PATH}`); process.exit(2); }
const RELATIVE_CAMERAS = RELATIVE_PATH ? JSON.parse(readFileSync(RELATIVE_PATH, "utf8")) : null;
const CLINIC_REPLAY = REPLAY_PATH ? JSON.parse(readFileSync(REPLAY_PATH, "utf8")) : null;
if (isApp && !CLINIC_REPLAY && !RELATIVE_CAMERAS) {
  console.error("appadvanced/appmask modes require CAPTURE_CLINIC_REPLAY_JSON or CAPTURE_RELATIVE_JSON — refusing unregistered app capture");
  process.exit(2);
}
if (CLINIC_REPLAY && (!CLINIC_REPLAY.guidesUrl || !CLINIC_REPLAY.guidesSha1 || !CLINIC_REPLAY.groomMatrixWorld || !CLINIC_REPLAY.capsulesPacked)) {
  console.error("CAPTURE_CLINIC_REPLAY_JSON missing guidesUrl/guidesSha1/groomMatrixWorld/capsulesPacked — refusing");
  process.exit(2);
}
const camJsonText = await readFile(camJsonPath, "utf8");
const camData = JSON.parse(camJsonText);
// Camera files come in two shapes: the map shape this script has always
// read ({cameras: {<name>: {position, target, up, vfovDeg, ...}}}) and the
// P1a array shape ({cameras: [{name, vfov_deg, three: {...}}]}) that
// loadCameras parses. Both become a CameraRec for buildSpec/calibSpheres.
type StudioCam = { position: Vec3; target: Vec3; up: Vec3; vfovDeg: number; resolution: [number, number]; near: number; far: number; quaternion?: [number, number, number, number] };
const p1aCameras: CameraRec[] | null = Array.isArray(camData.cameras) ? loadCameras(camJsonText) : null;
const subject: SubjectSpec = { id: `studio-${label}`, bodyGlb: `generated-humanoids/${glb}`, hdriUrl: HDRI, bodyMeshName: "", garmentMeshNames: [] };
function cameraRec(camName: string): CameraRec {
  if (p1aCameras) {
    const found = p1aCameras.find((c) => c.name === camName);
    if (!found) throw new Error(`no camera ${camName} in ${camJsonPath}`);
    return found;
  }
  const cam = (camData.cameras?.[camName] ?? null) as StudioCam | null;
  if (!cam) throw new Error(`no camera ${camName} in ${camJsonPath}`);
  return {
    name: camName, resolution: cam.resolution, vfov_deg: cam.vfovDeg, near: cam.near, far: cam.far,
    three: { position: cam.position, target: cam.target, up: cam.up, quaternion: cam.quaternion ?? [0, 0, 0, 1] },
  };
}
const camList = camsCsv.split(",").map((s: string) => s.trim()).filter(Boolean);
if (!camList.length) { console.error("no cameras named in <camsCsv>"); process.exit(2); }

const W = process.cwd();
const { chromium } = await import(path.join(W, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));
const { spawnPortlessDevServer, stopPortlessDevServer } = await import(path.join(W, "tools/openclinxr/evidence/lib/portless-server.ts"));

await withPortlessServer(
  { spawnPortlessDevServer, stopPortlessDevServer },
  { filter: "@openclinxr/ui-xr", cwd: W, readyTimeoutMs: 180_000 },
  async (server) => {
    const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
    try {
      for (const camName of camList) {
        const camRec = cameraRec(camName);
        const [width, height] = camRec.resolution;
        const tag = `${label}-${camName}`;
        const outDir = path.join(outRoot, `cap-${tag}`);
        await mkdir(outDir, { recursive: true });
        // buildSpec owns the spec shape (cameraOverride, rigOverride HDRI,
        // parity levers, masks); the levers below reproduce exactly the
        // parity blocks this script used to hand-build per mode, and
        // strandHair is added on top as before.
        const isMaskMode = MODE === "legacy-mask";
        const levers: Record<string, unknown> = isMaskMode
          ? {}
          : MODE === "legacy"
            ? { toneMapping: "ACESFilmic" }
            : { toneMapping: "AgX", aa: "ssaa", ssaa: { scale: 4, filter: "gauss15" } };
        const spec = buildSpec(camRec, subject, {
          levers, masks: isMaskMode,
          calibSpheres: CALIB && !isMaskMode ? calibSpheres(camRec) : null,
          nohair: false,
        });
        spec["strandHair"] = true;
        await writeFile(path.join(outDir, `camera-${camName}.json`), JSON.stringify({ glb, mode: MODE, cameraOverride: spec["cameraOverride"] }, null, 1));
        if (isApp) {
      const appHead = {
        ...(() => { const m = /env(\d+)/.exec(MODE); return m ? { envSampleCount: parseInt(m[1] as string, 10) } : {}; })(),
        envScrambleSeed: ENV_SEED,
        lobeSampleCount: LOBE_COUNT,
        selfShadow: !MODE.includes("noshadow"),
        transmission: !MODE.includes("notrans"),
        clusterVisibility: MODE.includes("cluster"),
        hideBody: HIDE_BODY_ONLY,
        blackBackground: BLACK_BG,
        freezeGuides: true,
      };
      if (CLINIC_REPLAY) {
        // Replay the frozen clinic snapshot under the cameraOverride record
        // from the cameras file — no lab settle, no camera transplant.
        spec["appAdvancedHair"] = { ...appHead, clinicReplay: CLINIC_REPLAY };
      } else {
        const rel = RELATIVE_CAMERAS?.[camName];
        if (!rel?.boneMatrix || !rel?.camMatrix) throw new Error(`CAPTURE_RELATIVE_JSON has no bone/cam matrix for ${camName} — refusing unregistered app capture`);
        spec["appAdvancedHair"] = { ...appHead, cameraRelative: { clinicBoneMatrix: rel.boneMatrix, clinicCameraMatrix: rel.camMatrix } };
      }
    } else if (isAdvanced) {
      spec["advancedHair"] = {
        canonicalUrl: CANONICAL_URL,
        ...(() => { const m = /env(\d+)/.exec(MODE); return m ? { envSampleCount: parseInt(m[1] as string, 10) } : {}; })(),
        envScrambleSeed: ENV_SEED,
        lobeSampleCount: LOBE_COUNT,
        ...(HIDE_BODY_ONLY ? { hideBody: true } : {}),
        ...(BLACK_BG ? { blackBackground: true } : {}),
        selfShadow: !MODE.includes("noshadow"),
        transmission: !MODE.includes("notrans"),
        flatHair: MODE.includes("mask"),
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
          // Settled vs post-finalize guide texture: drift is measured and recorded.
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
          if (isAdvanced || isApp) {
            // Scene-linear half frame (pre-AgX native reconstruction target).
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
            if (MODE.startsWith("appmask")) {
              await page.evaluate(`(()=>{const root=window.__openClinXrIsolatedSceneRoot;root.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uDebugModeAdv)o.material.uniforms.uDebugModeAdv.value=0});window.__openClinXrIsolatedRenderFrame?.()})()`);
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
    }
  },
);
console.log("STUDIO_CAPTURE_DONE", label, MODE);
