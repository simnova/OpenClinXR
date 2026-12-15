/**
 * HS-1 hair score on the app's own render.
 *
 * Scores one actor (scenario + glb stem) with whatever .cxrhair is currently
 * beside it: for each of 6 views at 0.75 m it screenshots a still, then runs
 * five measurement renders synchronously inside one page.evaluate (same held
 * camera, same frame — no sim/animation step can interleave). Each view is
 * then sampled twice ~1 s apart and the mean reported, since the actor's
 * idle motion moves hair and framing between captures:
 *
 *   S0 scalp-only, normal material      S1 scalp-only, scalp -> flat magenta
 *   B0 full scene, normal material      B1 full scene, scalp -> flat magenta
 *   H  hair-only on a black background (lit, normal materials)
 *
 * bare        = |scalp pixels still visible in B| / |scalp pixels in S|
 * bare_patch  = largest B component after disc opening / |S|
 * streak      = share of crown/upper-ROI hair pixels >18 luma above median9
 * streak_rel  = share > max(6, 0.25 * local median9) above local median9
 *
 * Magenta is applied as emissive (1,0,1) on a clone of the scalp's own
 * material, so tone mapping / sRGB keep it unpredictable; both passes are
 * compared differentially (magenta-ward shift), never by absolute colour.
 *
 * Usage:
 *   mise exec -- pnpm exec tsx tools/openclinxr/asset-pipeline/hair/strand-hair/app-score/score-actor.ts <out> <scenarioId> <glbStem> [--disc-diameter 5]
 *
 * The 5 px disc is fixed for this 0.75 m camera. Measured 2026-12-15 on the
 * shipped nurse bob, the part line is 2 px wide. Crown bare_patch_px by disc:
 *   disc 3: main 23.5 / 21.5 (two runs), part_dot 0.6 104.5, hw1 89
 *   disc 5: main 0 / 0,                  part_dot 0.6 83,    hw1 68.5
 * Disc 5 is the smallest that reads the part line as 0 and keeps both
 * whorl patches the stills show. bare measures the strand_hair_scalp mesh
 * only, so hair shape defects (a standing crest, loops) still need a graded still.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { encodePngRgb, maskPng } from "./png-io.js";
import { barePatch, bareRatio, crownRoi, erodeMask, hairMask, type RgbImage, scalpMask, streakShares } from "./score-math.js";

const W = process.cwd();

const VIEWS = [
  { key: "front", yaw: 0, elev: 4 },
  { key: "t34", yaw: 40, elev: 4 },
  { key: "side", yaw: 90, elev: 4 },
  { key: "b34", yaw: 135, elev: 4 },
  { key: "back", yaw: 180, elev: 4 },
  { key: "crown", yaw: 180, elev: 65 },
] as const;

// Measurement frame: viewport aspect 1280x1000 scaled down.
const MW = 480;
const MH = 375;
const DEFAULT_DISC_DIAMETER = 5;

function discDiameterArg(args: string[]): number {
  const index = args.indexOf("--disc-diameter");
  if (index < 0) return DEFAULT_DISC_DIAMETER;
  const diameter = Number(args[index + 1]);
  if (!Number.isInteger(diameter) || diameter < 1 || diameter % 2 === 0) {
    throw new Error(`--disc-diameter must be a positive odd integer, got ${args[index + 1] ?? ""}`);
  }
  return diameter;
}

function b64ToRgb(b64: string, w: number, h: number): RgbImage {
  const raw = Buffer.from(b64, "base64");
  if (raw.length !== w * h * 3) throw new Error(`pixel buffer size ${raw.length} != ${w}x${h}x3`);
  return { w, h, data: new Uint8Array(raw) };
}

function holdCameraJS(yawDeg: number, elevDeg: number): string {
  return `(() => {
    const b = window.__h.bone;
    b.updateWorldMatrix(true, false);
    const e = b.matrixWorld.elements;
    const l = Math.hypot(e[8], e[10]) || 1;
    const a = Math.atan2(e[8] / l, e[10] / l) + ${yawDeg} * Math.PI / 180;
    const x = e[12], y = e[13] + 0.05, z = e[14];
    const el = ${elevDeg} * Math.PI / 180;
    const horiz = 0.75 * Math.cos(el), dy = 0.75 * Math.sin(el);
    const c = window.__openClinXrDebugCamera.clone(false);
    c.position.set(x + horiz * Math.sin(a), y + dy, z + horiz * Math.cos(a));
    c.fov = 32; c.near = 0.02;
    c.lookAt(x, y - 0.03, z);
    c.updateProjectionMatrix(); c.updateMatrixWorld(true);
    window.__openClinXrDebugHoldCamera = c;
    return true;
  })()`;
}

// Five measurement renders + 2d copies in one synchronous block: same camera,
// same frame. Returns base64 RGB frames { s0, s1, b0, b1, hair } at MW x MH.
function measureJS(): string {
  return `(() => {
    const scene = window.__openClinXrDebugScene;
    const cam = window.__openClinXrDebugHoldCamera;
    const renderer = window.__hs1r;
    if (!scene || !cam || !renderer) return { error: "no scene/cam/renderer" };
    let scalp = null, hairGroup = null;
    scene.traverse((o) => {
      if (o.name === "strand_hair_scalp") scalp = o;
      if (o.name === "strand_hair") hairGroup = o;
    });
    if (!scalp) return { error: "no scalp mesh (strand_hair_scalp)" };
    if (!hairGroup) return { error: "no strand_hair group" };
    const W2 = ${MW}, H2 = ${MH};
    let c2d = window.__hs1canvas;
    if (!c2d || c2d.width !== W2) {
      c2d = document.createElement("canvas"); c2d.width = W2; c2d.height = H2;
      window.__hs1canvas = c2d;
    }
    const ctx = c2d.getContext("2d", { willReadFrequently: true });
    const gl = renderer.domElement;
    const snap = () => {
      ctx.drawImage(gl, 0, 0, gl.width, gl.height, 0, 0, W2, H2);
      const px = ctx.getImageData(0, 0, W2, H2).data;
      const rgb = new Uint8Array(W2 * H2 * 3);
      for (let i = 0, j = 0; i < px.length; i += 4, j += 3) {
        rgb[j] = px[i]; rgb[j + 1] = px[i + 1]; rgb[j + 2] = px[i + 2];
      }
      let bin = "";
      for (let i = 0; i < rgb.length; i += 32768) {
        bin += String.fromCharCode.apply(null, rgb.subarray(i, i + 32768));
      }
      return btoa(bin);
    };
    const hidden = [];
    const hideAllBut = (keep) => {
      const set = new Set(keep);
      scene.traverse((o) => { if (o.visible && !set.has(o)) { hidden.push(o); o.visible = false; } });
    };
    const restore = () => { for (const o of hidden.splice(0)) o.visible = true; };
    const ancestors = (o) => { const s = []; let n = o; while (n) { s.push(n); n = n.parent; } return s; };
    hideAllBut(ancestors(scalp));
    renderer.render(scene, cam);
    const s0 = snap();
    const origMat = scalp.material;
    const m = origMat.clone();
    m.color.setRGB(0, 0, 0); m.emissive.setRGB(1, 0, 1); m.emissiveIntensity = 1;
    scalp.material = m;
    renderer.render(scene, cam);
    const s1 = snap();
    scalp.material = origMat;
    restore();
    renderer.render(scene, cam);
    const b0 = snap();
    scalp.material = m;
    renderer.render(scene, cam);
    const b1 = snap();
    scalp.material = origMat;
    const hairMeshes = [];
    hairGroup.traverse((o) => {
      if (o.isMesh && o.visible && o.name !== "strand_hair_scalp") hairMeshes.push(o);
    });
    const keepLights = [];
    scene.traverse((o) => { if (o.isLight) keepLights.push(o); });
    hideAllBut(ancestors(hairGroup).concat(hairMeshes, keepLights));
    const bg = scene.background;
    const bgIsColor = !!(bg && bg.isColor);
    const bgHex = bgIsColor ? bg.getHex() : 0;
    if (bgIsColor) bg.setHex(0);
    renderer.render(scene, cam);
    const h = snap();
    if (bgIsColor) bg.setHex(bgHex);
    restore();
    m.dispose();
    return { w: W2, h: H2, s0, s1, b0, b1, hair: h };
  })()`;
}

function benchJS(): string {
  return `(async () => {
    const r = window.__hs1r;
    const s = window.__openClinXrDebugScene, c = window.__openClinXrDebugHoldCamera;
    const gl = r.getContext(), px = new Uint8Array(4), t = [], u = [];
    for (let i = 0; i < 200; i++) {
      const a = performance.now();
      r.render(s, c);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      t.push(performance.now() - a); u.push(window.__h.ms);
      if (i % 10 === 9) await new Promise((q) => setTimeout(q, 0));
    }
    const q = (v, p) => +[...v].sort((x, y) => x - y)[Math.floor(p * (v.length - 1))].toFixed(2);
    return { median: q(t, 0.5), p95: q(t, 0.95), update: q(u, 0.5), tris: r.info.render.triangles };
  })()`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const [out = "", scenarioId = "", stem = ""] = args;
  if (!out || !scenarioId || !stem) {
    throw new Error("usage: score-actor.ts <out> <scenarioId> <glbStem> [--disc-diameter 5]");
  }
  const discDiameter = discDiameterArg(args);
  await mkdir(out, { recursive: true });
  const { chromium } = await import(path.join(W, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));
  const { spawnPortlessDevServer, stopPortlessDevServer } = await import(
    path.join(W, "tools/openclinxr/evidence/lib/portless-server.ts")
  );
  const server = await spawnPortlessDevServer({ filter: "@openclinxr/ui-xr", cwd: W, readyTimeoutMs: 180_000 });
  const browser = await chromium.launch({
    headless: true,
    args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"],
  });
  const views: Record<string, unknown>[] = [];
  let bench: unknown = null;
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
    page.on("pageerror", (e: Error) => console.log("pageerror", e.message.slice(0, 400)));
    const gotoUrl = `${server.url}?scenarioId=${scenarioId}&capture=scene-only&hair=strand`;
    await page.goto(gotoUrl, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await page.waitForFunction(
      "(()=>{const e=window.__openClinXrSceneAssetEvidence;return e&&e.pendingCount===0&&e.loadedCount>0})()",
      undefined,
      { timeout: 180_000 },
    );
    await page.waitForTimeout(6000);
    const info = await page.evaluate(`(() => {
      const scene = window.__openClinXrDebugScene;
      let actor = null;
      scene.traverse((o) => {
        if (String(o.userData?.openClinXrAssetPath || "").includes(${JSON.stringify(stem)})) actor = o;
      });
      if (!actor) return { error: "no actor" };
      let bone = null, strand = null, scalp = null;
      actor.traverse((o) => {
        if (o.isBone && /^head$/i.test(o.name)) bone = o;
        if (o.name === "strand_hair") strand = o;
        if (o.name === "strand_hair_scalp") scalp = o;
      });
      window.__h = { bone };
      const prev = scene.onBeforeRender;
      scene.onBeforeRender = function (r, ...a) {
        window.__hs1r = r;
        const t = performance.now();
        if (prev) prev.call(this, r, ...a);
        window.__h.ms = performance.now() - t;
      };
      return { strand: !!strand, scalp: !!scalp };
    })()`);
    console.log(JSON.stringify(info));
    if ((info as { error?: string }).error) throw new Error("no actor");
    if (!(info as { strand?: boolean }).strand) throw new Error("strand hair not attached — check .cxrhair + strand-hair.json");
    if (!(info as { scalp?: boolean }).scalp) throw new Error("no scalp mesh — cannot score bare");

    for (const v of VIEWS) {
      const bareSamples: number[] = [];
      const barePatchPxSamples: number[] = [];
      const barePatchShareSamples: number[] = [];
      const streakSamples: number[] = [];
      const streakRelSamples: number[] = [];
      let first: { scalpPixels: number; visiblePixels: number; roiPixels: number; hairPixels: number } | null = null;
      for (let s = 0; s < 2; s++) {
        await page.evaluate(holdCameraJS(v.yaw, v.elev));
        await page.waitForTimeout(1000);
        if (s === 0) await page.screenshot({ path: path.join(out, `hs1-${v.key}.png`) });
        const m = (await page.evaluate(measureJS())) as
          | { error: string }
          | { w: number; h: number; s0: string; s1: string; b0: string; b1: string; hair: string };
        if ("error" in m) throw new Error(`measure ${v.key}#${s}: ${m.error}`);
        const sMask = scalpMask(b64ToRgb(m.s0, m.w, m.h), b64ToRgb(m.s1, m.w, m.h));
        const bMask = scalpMask(b64ToRgb(m.b0, m.w, m.h), b64ToRgb(m.b1, m.w, m.h));
        const bare = bareRatio(sMask, bMask);
        const patch = barePatch(sMask, bMask, m.w, m.h, discDiameter);
        const hairImg = b64ToRgb(m.hair, m.w, m.h);
        const hm = hairMask(hairImg);
        const hairPixels = hm.reduce((n, x) => n + x, 0);
        const roi = erodeMask(crownRoi(hm, m.w, m.h), m.w, m.h, 4);
        const st = streakShares(hairImg, roi);
        const artifactPrefix = path.join(out, `hs1-${v.key}-s${s + 1}`);
        await Promise.all([
          writeFile(`${artifactPrefix}-scalp-mask.png`, maskPng(sMask, m.w, m.h)),
          writeFile(`${artifactPrefix}-visible-mask.png`, maskPng(bMask, m.w, m.h)),
          writeFile(`${artifactPrefix}-hair.png`, encodePngRgb(m.w, m.h, hairImg.data)),
        ]);
        bareSamples.push(bare.bare);
        barePatchPxSamples.push(patch.barePatchPx);
        barePatchShareSamples.push(patch.barePatchShare);
        streakSamples.push(st.streak);
        streakRelSamples.push(st.streakRel);
        first ??= { scalpPixels: bare.scalpPixels, visiblePixels: bare.visiblePixels, roiPixels: st.roiPixels, hairPixels };
      }
      const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
      views.push({
        view: v.key,
        yawDeg: v.yaw,
        elevDeg: v.elev,
        bare: +mean(bareSamples).toFixed(4),
        bareSamples: bareSamples.map((x) => +x.toFixed(4)),
        bare_patch_px: +mean(barePatchPxSamples).toFixed(1),
        bare_patch_px_samples: barePatchPxSamples,
        bare_patch_share: +mean(barePatchShareSamples).toFixed(6),
        bare_patch_share_samples: barePatchShareSamples.map((x) => +x.toFixed(6)),
        opening_disc_diameter: discDiameter,
        ...first,
        streak: +mean(streakSamples).toFixed(4),
        streakSamples: streakSamples.map((x) => +x.toFixed(4)),
        streak_rel: +mean(streakRelSamples).toFixed(4),
        streak_rel_samples: streakRelSamples.map((x) => +x.toFixed(4)),
      });
      console.log(JSON.stringify(views.at(-1)));
    }
    await page.evaluate(holdCameraJS(0, 4));
    await page.waitForTimeout(400);
    try {
      bench = await page.evaluate(benchJS());
    } catch (e) {
      console.log(`bench skipped: ${(e as Error).message.split("\n")[0]}`);
    }
    console.log(JSON.stringify({ bench }));
    await page.close();
  } finally {
    await browser.close();
    await stopPortlessDevServer(server.proc);
  }
  const score = {
    tool: "hs1-app-score",
    scenarioId,
    stem,
    views,
    bench,
    viewsSpec: VIEWS.map((v) => ({ ...v })),
    measurePx: [MW, MH],
    opening_disc_diameter: discDiameter,
    opening_disc_basis: "CLI/default; default 5 px = provisional 3 px part width * 1.5, ceil to odd",
  };
  await writeFile(path.join(out, "score.json"), `${JSON.stringify(score, null, 1)}\n`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
