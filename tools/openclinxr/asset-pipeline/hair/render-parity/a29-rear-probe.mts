// A29 rear34 magenta probe: advanced nurse at the a27 rear34 camera.
// Bisection screenshots + centre-raycast + material inventory.
import { mkdir, readFileSync, existsSync } from "node:fs";
import { mkdir as mkdirP } from "node:fs/promises";
import path from "node:path";

const OUT = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r29/diag-rear-probe";
const W = process.cwd();
const { chromium } = await import(path.join(W, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));
const { spawnPortlessDevServer, stopPortlessDevServer } = await import(path.join(W, "tools/openclinxr/evidence/lib/portless-server.ts"));
await mkdirP(OUT, { recursive: true });
const server = await spawnPortlessDevServer({ filter: "@openclinxr/ui-xr", cwd: W, readyTimeoutMs: 180_000 });
const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(1_800_000);
  page.on("console", (m: any) => { if (m.type() === "error" || /THREE|WebGL|shader|strand|error/i.test(m.text())) console.log("console", m.type(), m.text().slice(0, 600)); });
  page.on("pageerror", (e: Error) => console.log("pageerror", e.message.slice(0, 600)));
  await page.addInitScript(`(()=>{let v=0;window.__virtFreeze=false;window.__virtStep=(ms)=>{v+=ms};window.__virtNow=()=>v;performance.now=()=>v;window.__openClinXrPinMixerTimeSeconds=0;window.__openClinXrPinPhaseOffsetMs=480})()`);
  await page.goto(`${server.url}?scenarioId=ed_chest_pain_priority_v1&capture=scene-only&hair=strand&hairShading=advanced&openclinxrDeterministicCapture=1`, { waitUntil: "domcontentloaded", timeout: 120_000 });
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
    window.__probeCam = c;
  }, { cam });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(OUT, "probe-A-advanced-rear.png") });
  const inventory: any = await page.evaluate(() => {
    const scene = window.__openClinXrDebugScene;
    const cam = window.__probeCam;
    const out: any = { centreHits: [], magentaMats: [], errors: [] };
    // centre raycast
    try {
      const rc = new (cam.position.constructor)();
      // use three Raycaster via a scene traverse clone of direction
      const origin = cam.position.clone();
      const dir = new (cam.position.constructor)(0, 0, -1).applyQuaternion(cam.quaternion);
      const THREE_RAY = origin.constructor;
      // intersectObjects needs Raycaster; grab it from a mesh constructor frankenstein is messy:
      // instead walk meshes and test frustum containment of bounding spheres along the ray.
      scene.traverse((o: any) => {
        if (!o.isMesh) return;
        const g = o.geometry;
        if (g?.boundingSphere) {
          const c = g.boundingSphere.center.clone().applyMatrix4(o.matrixWorld);
          const toC = c.clone().sub(origin);
          const t = toC.dot(dir);
          if (t > 0) {
            const closest = origin.clone().addScaledVector(dir, t);
            const d = closest.distanceTo(c);
            if (d < g.boundingSphere.radius * 1.5) out.centreHits.push({ name: o.name || "", mat: (Array.isArray(o.material) ? o.material[0] : o.material)?.name || "", t: +t.toFixed(2), d: +d.toFixed(2), r: +g.boundingSphere.radius.toFixed(2), visible: o.visible });
          }
          const m = Array.isArray(o.material) ? o.material : [o.material];
          for (const mm of m) {
            const col = mm?.color;
            if (col && col.r > 0.9 && col.g < 0.1 && col.b > 0.9) out.magentaMats.push({ obj: o.name || "", mat: mm.name || "" });
          }
        }
      });
    } catch (e) { out.errors.push(String(e)); }
    out.centreHits = out.centreHits.sort((a: any, b: any) => a.t - b.t).slice(0, 12);
    return out;
  });
  console.log("inventory", JSON.stringify(inventory, null, 1).slice(0, 3000));
  // B: hide strand group
  await page.evaluate(() => { const s = window.__openClinXrDebugScene; s.traverse((o: any) => { if (o.name === "strand_hair") o.visible = false; }); });
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, "probe-B-strand-hidden.png") });
  // C: show strand, hide scalp only
  await page.evaluate(() => { const s = window.__openClinXrDebugScene; s.traverse((o: any) => { if (o.name === "strand_hair") o.visible = true; if (o.name === "strand_hair_scalp") o.visible = false; }); });
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, "probe-C-scalp-hidden.png") });
  // D: strand debug mask (uDebugModeAdv=11) - isolates fragment NaN vs geometry cover
  await page.evaluate(() => { const s = window.__openClinXrDebugScene; s.traverse((o: any) => { if (o.isMesh && o.material?.uniforms?.uDebugModeAdv) o.material.uniforms.uDebugModeAdv.value = 11; if (o.name === "strand_hair_scalp") o.visible = true; }); });
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(OUT, "probe-D-mask.png") });
  console.log("PROBE_DONE", OUT);
} finally {
  await browser.close();
  await stopPortlessDevServer(server.proc);
}
