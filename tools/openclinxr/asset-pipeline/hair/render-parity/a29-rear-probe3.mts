// A29 rear probe 3: pass frame-completion timeline at rear vs profile.
import { readFileSync } from "node:fs";
import { mkdir as mkdirP } from "node:fs/promises";
import path from "node:path";
const OUT = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r29/diag-rear-probe3";
const W = process.cwd();
const { chromium } = await import(path.join(W, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));
const { spawnPortlessDevServer, stopPortlessDevServer } = await import(path.join(W, "tools/openclinxr/evidence/lib/portless-server.ts"));
await mkdirP(OUT, { recursive: true });
const server = await spawnPortlessDevServer({ filter: "@openclinxr/ui-xr", cwd: W, readyTimeoutMs: 180_000 });
const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(1_800_000);
  await page.addInitScript(`(()=>{let v=0;window.__virtFreeze=false;window.__virtStep=(ms)=>{v+=ms};window.__virtNow=()=>v;performance.now=()=>v;window.__openClinXrPinMixerTimeSeconds=0;window.__openClinXrPinPhaseOffsetMs=480})()`);
  await page.goto(`${server.url}?scenarioId=ed_chest_pain_priority_v1&capture=scene-only&hair=strand&hairShading=advanced&openclinxrDeterministicCapture=1`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction("(()=>{const e=window.__openClinXrSceneAssetEvidence;return e&&e.pendingCount===0&&e.loadedCount>0})()", undefined, { timeout: 180_000 });
  await page.waitForTimeout(6000);
  await page.evaluate(`window.__virtFreeze=true`);
  for (let i = 0; i < 12; i++) { await page.evaluate(`window.__virtStep(1000/60)`); await page.waitForTimeout(60); }
  const cams = JSON.parse(readFileSync("/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r27/clinic-camera-nurse-a27.json", "utf8"));
  for (const view of ["profile_p", "rear34"]) {
    const cam = cams[view];
    const base: number = await page.evaluate(({ cam }: any) => {
      const c = window.__openClinXrDebugCamera.clone(false);
      c.position.set(cam.position[0], cam.position[1], cam.position[2]);
      c.quaternion.set(cam.quaternion[0], cam.quaternion[1], cam.quaternion[2], cam.quaternion[3]);
      c.fov = cam.fov; c.near = 0.02; c.aspect = 1280 / 1000; c.updateProjectionMatrix(); c.updateMatrixWorld(true);
      window.__openClinXrDebugHoldCamera = c;
      const scene = window.__openClinXrDebugScene;
      let frames = null;
      scene.traverse((o: any) => { if (o.name === "strand_hair" && o.userData?.strandHairDiagnostics?.resolvedFrame) frames = o.userData.strandHairDiagnostics.resolvedFrame.frames; });
      return frames ?? -1;
    }, { cam });
    console.log(view, "baseFrames", base);
    for (let k = 0; k < 6; k++) {
      await page.waitForTimeout(3000);
      const f: number = await page.evaluate(() => {
        const scene = window.__openClinXrDebugScene; let frames = null;
        scene.traverse((o: any) => { if (o.name === "strand_hair" && o.userData?.strandHairDiagnostics?.resolvedFrame) frames = o.userData.strandHairDiagnostics.resolvedFrame.frames; });
        return frames ?? -1;
      });
      console.log(view, `t+${(k + 1) * 3}s frames=${f} delta=${f - base}`);
    }
    await page.screenshot({ path: path.join(OUT, `probe3-${view}.png`) });
  }
  console.log("PROBE3_DONE", OUT);
} finally {
  await browser.close();
  await stopPortlessDevServer(server.proc);
}
