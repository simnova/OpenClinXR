// A29 rear probe 2: per-actor strand bisection at nurse rear34 (advanced).
import { readFileSync } from "node:fs";
import { mkdir as mkdirP } from "node:fs/promises";
import path from "node:path";
const OUT = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r29/diag-rear-probe2";
const W = process.cwd();
const { chromium } = await import(path.join(W, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));
const { spawnPortlessDevServer, stopPortlessDevServer } = await import(path.join(W, "tools/openclinxr/evidence/lib/portless-server.ts"));
await mkdirP(OUT, { recursive: true });
const server = await spawnPortlessDevServer({ filter: "@openclinxr/ui-xr", cwd: W, readyTimeoutMs: 180_000 });
const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(1_800_000);
  page.on("console", (m: any) => { if (m.type() === "error" || /THREE|WebGL|shader|error/i.test(m.text())) console.log("console", m.type(), m.text().slice(0, 500)); });
  page.on("pageerror", (e: Error) => console.log("pageerror", e.message.slice(0, 500)));
  await page.addInitScript(`(()=>{let v=0;window.__virtFreeze=false;window.__virtStep=(ms)=>{v+=ms};window.__virtNow=()=>v;performance.now=()=>v;window.__openClinXrPinMixerTimeSeconds=0;window.__openClinXrPinPhaseOffsetMs=480})()`);
  await page.goto(`${server.url}?scenarioId=ed_chest_pain_priority_v1&capture=scene-only&hair=strand&hairShading=advanced&openclinxrDeterministicCapture=1`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction("(()=>{const e=window.__openClinXrSceneAssetEvidence;return e&&e.pendingCount===0&&e.loadedCount>0})()", undefined, { timeout: 180_000 });
  await page.waitForTimeout(6000);
  await page.evaluate(`window.__virtFreeze=true`);
  for (let i = 0; i < 12; i++) { await page.evaluate(`window.__virtStep(1000/60)`); await page.waitForTimeout(60); }
  const cam = JSON.parse(readFileSync("/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r27/clinic-camera-nurse-a27.json", "utf8")).rear34;
  const info: any = await page.evaluate(({ cam }: any) => {
    const c = window.__openClinXrDebugCamera.clone(false);
    c.position.set(cam.position[0], cam.position[1], cam.position[2]);
    c.quaternion.set(cam.quaternion[0], cam.quaternion[1], cam.quaternion[2], cam.quaternion[3]);
    c.fov = cam.fov; c.near = 0.02; c.aspect = 1280 / 1000; c.updateProjectionMatrix(); c.updateMatrixWorld(true);
    window.__openClinXrDebugHoldCamera = c;
    const scene = window.__openClinXrDebugScene;
    const actors: any[] = [];
    scene.traverse((o: any) => {
      if (o.name === "strand_hair") {
        let actor = o; while (actor.parent && !actor.userData?.openClinXrAssetPath) actor = actor.parent;
        const meshes: any[] = [];
        o.traverse((m: any) => {
          if (m.isMesh && m.material?.uniforms) {
            meshes.push({
              name: m.name || "", visible: m.visible,
              uDrawSize: m.material.uniforms.uDrawSize?.value?.toArray?.() ?? null,
              uPhysicalWidthOnly: m.material.uniforms.uPhysicalWidthOnly?.value ?? null,
              uBodyProjection: m.material.uniforms.uBodyProjection?.value ?? null,
              uBodyCapsuleCount: m.material.uniforms.uBodyCapsuleCount?.value ?? null,
              inst: m.geometry.instanceCount ?? null,
            });
          } else if (m.isMesh) meshes.push({ name: m.name || "(scalp)", visible: m.visible, scalp: true });
        });
        actors.push({ assetPath: String(actor.userData?.openClinXrAssetPath || ""), groupVisible: o.visible, diag: o.userData?.strandHairDiagnostics ?? null, meshes });
      }
    });
    return { actors };
  }, { cam });
  console.log("ACTORS", JSON.stringify(info, null, 1).slice(0, 5000));
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(OUT, "p2-A-both.png") });
  const hide = async (needle: string, file: string) => {
    await page.evaluate((n: string) => {
      const scene = window.__openClinXrDebugScene;
      scene.traverse((o: any) => {
        if (o.name === "strand_hair") {
          let a = o; while (a.parent && !a.userData?.openClinXrAssetPath) a = a.parent;
          if (String(a.userData?.openClinXrAssetPath || "").includes(n)) o.visible = false;
        }
      });
    }, needle);
    await page.waitForTimeout(2500);
    await page.screenshot({ path: path.join(OUT, file) });
    await page.evaluate(() => { const s = window.__openClinXrDebugScene; s.traverse((o: any) => { if (o.name === "strand_hair") o.visible = true; }); });
    await page.waitForTimeout(800);
  };
  await hide("nurse", "p2-B-nurse-hidden.png");
  await hide("robert", "p2-C-robert-hidden.png");
  console.log("PROBE2_DONE", OUT);
} finally {
  await browser.close();
  await stopPortlessDevServer(server.proc);
}
