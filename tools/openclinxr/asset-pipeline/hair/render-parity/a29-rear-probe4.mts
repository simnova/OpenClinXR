// A29 rear probe 4: uniform bisection of the advanced rear explosion.
import { readFileSync } from "node:fs";
import { mkdir as mkdirP } from "node:fs/promises";
import path from "node:path";
const OUT = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r29/diag-rear-probe4";
const W = process.cwd();
const { chromium } = await import(path.join(W, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));
const { spawnPortlessDevServer, stopPortlessDevServer } = await import(path.join(W, "tools/openclinxr/evidence/lib/portless-server.ts"));
await mkdirP(OUT, { recursive: true });
const server = await spawnPortlessDevServer({ filter: "@openclinxr/ui-xr", cwd: W, readyTimeoutMs: 180_000 });
const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(1_800_000);
  page.on("console", (m: any) => { if (m.type() === "error" || /THREE|WebGL|shader/i.test(m.text())) console.log("console", m.type(), m.text().slice(0, 500)); });
  await page.addInitScript(`(()=>{let v=0;window.__virtFreeze=false;window.__virtStep=(ms)=>{v+=ms};window.__virtNow=()=>v;performance.now=()=>v;window.__openClinXrPinMixerTimeSeconds=0;window.__openClinXrPinPhaseOffsetMs=480})()`);
  await page.goto(`${server.url}?scenarioId=ed_chest_pain_priority_v1&capture=scene-only&hair=strand&hairShading=advanced&hairResolved=0&openclinxrDeterministicCapture=1`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction("(()=>{const e=window.__openClinXrSceneAssetEvidence;return e&&e.pendingCount===0&&e.loadedCount>0})()", undefined, { timeout: 180_000 });
  await page.waitForTimeout(6000);
  await page.evaluate(`window.__virtFreeze=true`);
  for (let i = 0; i < 12; i++) { await page.evaluate(`window.__virtStep(1000/60)`); await page.waitForTimeout(60); }
  const cam = JSON.parse(readFileSync("/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r27/clinic-camera-nurse-a27.json", "utf8")).rear34;
  await page.evaluate(({ cam }: any) => {
    const c = window.__openClinXrDebugCamera.clone(false);
    c.position.set(cam.position[0], cam.position[1], cam.position[2]);
    c.quaternion.set(cam.quaternion[0], cam.quaternion[1], cam.quaternion[2], cam.quaternion[3]);
    c.fov = cam.fov; c.near = 0.02; c.aspect = 1280 / 1000; c.updateProjectionMatrix(); c.updateMatrixWorld(true);
    window.__openClinXrDebugHoldCamera = c;
  }, { cam });
  const shot = async (name: string) => { await page.waitForTimeout(3000); await page.screenshot({ path: path.join(OUT, name) }); console.log("shot", name); };
  const nurseUniforms = `window.__openClinXrDebugScene.traverse(o=>{if(o.name==="strand_hair"){let a=o;while(a.parent&&!a.userData?.openClinXrAssetPath)a=a.parent;if(String(a.userData?.openClinXrAssetPath||"").includes("nurse"))window.__nurseStrand=o;}})`;
  await page.evaluate(nurseUniforms);
  await shot("p4-A-baseline.png");
  // B: uWidthRoot = 0 (degenerate ribbons)
  await page.evaluate(() => { window.__nurseStrand.traverse((o: any) => { if (o.isMesh && o.material?.uniforms?.uWidthRoot) o.material.uniforms.uWidthRoot.value = 0; }); });
  await shot("p4-B-width0.png");
  await page.evaluate(() => { window.__nurseStrand.traverse((o: any) => { if (o.isMesh && o.material?.uniforms?.uWidthRoot) o.material.uniforms.uWidthRoot.value = 0.00012728857; }); });
  // C: uPhysicalWidthOnly = 0
  await page.evaluate(() => { window.__nurseStrand.traverse((o: any) => { if (o.isMesh && o.material?.uniforms?.uPhysicalWidthOnly) o.material.uniforms.uPhysicalWidthOnly.value = 0; }); });
  await shot("p4-C-nativewidth.png");
  await page.evaluate(() => { window.__nurseStrand.traverse((o: any) => { if (o.isMesh && o.material?.uniforms?.uPhysicalWidthOnly) o.material.uniforms.uPhysicalWidthOnly.value = 1; }); });
  // D: self-shadow off + transmission off (fragment visibility paths)
  await page.evaluate(() => { window.__nurseStrand.traverse((o: any) => { if (o.isMesh && o.material?.uniforms?.uSelfShadowOn) o.material.uniforms.uSelfShadowOn.value = 0; if (o.isMesh && o.material?.uniforms?.uTransmissionOn) o.material.uniforms.uTransmissionOn.value = 0; }); });
  await shot("p4-D-novis.png");
  // E: camera back 2x
  await page.evaluate(({ cam }: any) => {
    const c = window.__openClinXrDebugHoldCamera;
    c.position.set(cam.position[0] * 0 + (cam.position[0] - (-0.9245)) * 2 - 0.9245, cam.position[1], cam.position[2] + ((-1.3881) - cam.position[2]) * -1);
    // simpler: move along -forward: forward = target-campos
    const t = [-0.9245, 1.5552, -1.3881];
    c.position.set(t[0] + (cam.position[0] - t[0]) * 2, t[1] + (cam.position[1] - t[1]) * 2, t[2] + (cam.position[2] - t[2]) * 2);
    c.updateMatrixWorld(true);
    window.__openClinXrDebugHoldCamera = c;
  }, { cam });
  await shot("p4-E-camera2x.png");
  const draws: any = await page.evaluate(() => {
    const out: any = {};
    window.__nurseStrand.traverse((o: any) => {
      if (o.isMesh && o.material?.uniforms?.uDrawSize) out.uDrawSize = o.material.uniforms.uDrawSize.value.toArray();
    });
    return out;
  });
  console.log("uniformsAtEnd", JSON.stringify(draws));
  console.log("PROBE4_DONE", OUT);
} finally {
  await browser.close();
  await stopPortlessDevServer(server.proc);
}
