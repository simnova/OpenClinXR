// A37 S2: rendered phase8 candidate on the frozen native clinic scene.
// ONE loaded browser scene serves every variant via the named modes in
// strandHairApi.setTransportVariant(): single10 (production), single5
// (rejected A36 control), phase8 (packed candidate), phase8anchor
// (-5mm anchor permutation), constant (single10 constant control).
// Revision + slot texture identity are verified before every draw.
//
// Per variant it captures, from the production fragment path:
//   PNG (native resolved ACES beauty): combined (mode 3); for C0 also
//     direct-only (mode 1) and secondary-only (mode 2) screenshots.
//   Linear RT (HalfFloat, NoToneMapping, hair-only on transparent black):
//     combined, direct, secondary, sampled indirect (dbg20), sumAp (dbg21),
//     secondary-dbg (dbg22), frame sampling position (dbg23), uvw (dbg24),
//     coverage (dbg25), view depth (dbg26), flat mask (dbg11).
// RT halfbin rows are BOTTOM-origin (readRenderTargetPixels convention), as
// in live-clinic-a28 matched captures.
//
// Usage: tsx a36-live-clinic.mts <outDir> <nurse|robert>
// Env: A37_VARIANTS=single10,single5,phase8,phase8anchor,constant (default all),
//      A37_VIEW=<view> (default nurse profile_p / robert rear34; held-out nurse rear34),
//      A36_PNG=1, A36_RT=1, A36_RT_W/H (default 1280x1000), A36_STEPS_SMOKE=1.
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const [out = "", slug = ""] = process.argv.slice(2);
if (!out || (slug !== "nurse" && slug !== "robert")) {
  console.error("usage: a37-live-clinic.mts <outDir> <nurse|robert>"); process.exit(2);
}
const STORE = "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const DIR27 = path.join(STORE, "r27");
const stem = slug === "nurse" ? "mpfb-clinical-nurse-adult" : "mpfb-gown-ed-robert-hayes";
const VIEW = process.env.A37_VIEW || (slug === "nurse" ? "profile_p" : "rear34");
const camPath = slug === "nurse" ? path.join(DIR27, "clinic-camera-nurse-a27.json") : path.join(STORE, "r21/clinic-camera-robert-adj3.json");
const guidesBin = path.join(DIR27, `clinic-${slug}-advanced/guides-clinic.bin`);
const guidesJsonPath = path.join(DIR27, `clinic-${slug}-advanced/guides-clinic.json`);
if (!existsSync(guidesBin) || !existsSync(camPath)) { console.error(`missing frozen guides/camera for ${slug}`); process.exit(2); }
const frozenCam = JSON.parse(readFileSync(camPath, "utf8"))[VIEW];
if (!frozenCam) { console.error(`no frozen camera view ${VIEW} in ${camPath}`); process.exit(2); }
const clinicRec = JSON.parse(readFileSync(guidesJsonPath, "utf8"));
if (clinicRec.sha1 !== createHash("sha1").update(await readFile(guidesBin)).digest("hex")) {
  console.error("guides-clinic.json sha1 mismatch vs bin — refusing"); process.exit(2);
}
const SMOKE = process.env.A36_STEPS_SMOKE === "1";
const WANT_PNG = process.env.A36_PNG !== "0";
const WANT_RT = process.env.A36_RT !== "0";
const RT_W = Number(process.env.A36_RT_W || 1280), RT_H = Number(process.env.A36_RT_H || 1000);

type VariantSpec = { cellM?: number; originShiftM?: [number, number, number]; reconstructionMode?: string; phaseAnchorShiftM?: [number, number, number]; constantFromField?: boolean } | null;
const VARIANTS: Record<string, VariantSpec> = {
  single10: null,
  single5: { reconstructionMode: "single5" },
  phase8: { reconstructionMode: "phase8" },
  phase8anchor: { reconstructionMode: "phase8", phaseAnchorShiftM: [-0.005, -0.005, -0.005] },
  constant: { constantFromField: true },
  // A36 ladder aliases (backward-compatible reuse of this driver):
  c0: null,
  c1: { cellM: 0.005 },
  c3: { constantFromField: true },
};
const wanted = SMOKE ? ["single10"] : (process.env.A37_VARIANTS || process.env.A36_VARIANTS || "single10,single5,phase8,phase8anchor,constant").split(",").map((s) => s.trim()).filter(Boolean);
for (const v of wanted) if (!(v in VARIANTS)) { console.error(`unknown variant ${v}`); process.exit(2); }

const draws: { name: string; mode: number; dbg: number }[] = [
  { name: "combined", mode: 3, dbg: 0 },
  { name: "direct", mode: 1, dbg: 0 },
  { name: "secondary", mode: 2, dbg: 0 },
  { name: "indirect", mode: 3, dbg: 20 },
  { name: "sumAp", mode: 3, dbg: 21 },
  { name: "secDbg22", mode: 3, dbg: 22 },
  { name: "framePos", mode: 3, dbg: 23 },
  { name: "uvw", mode: 3, dbg: 24 },
  { name: "coverage", mode: 3, dbg: 25 },
  { name: "viewDepth", mode: 3, dbg: 26 },
  { name: "mask", mode: 3, dbg: 11 },
];
// Variant-independent channels (direct, sumAp, framePos, coverage, depth,
// mask) are captured once at C0; per variant only the grid-dependent
// channels (indirect, secondary) plus, for C1, its combined/direct pair.
// uvw per variant is derived analytically from framePos + grid metadata.
const activeDrawsFor = (id: string): typeof draws => {
  if (SMOKE) return draws.filter((d) => d.name === "combined" || d.name === "indirect");
  if (id === "single10" || id === "c0") return draws;
  if (id === "phase8" || id === "single5" || id === "c1") return draws.filter((d) => ["combined", "direct", "secondary", "indirect"].includes(d.name));
  return draws.filter((d) => d.name === "secondary" || d.name === "indirect");
};
const rtDrawFilter = (process.env.A36_RT_DRAWS || "").split(",").map((s) => s.trim()).filter(Boolean);
const drawsFor = (id: string): typeof draws => {
  const base = activeDrawsFor(id);
  return rtDrawFilter.length ? base.filter((d) => rtDrawFilter.includes(d.name)) : base;
};

const W = process.cwd();
const { chromium } = await import(path.join(W, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));
const { spawnPortlessDevServer, stopPortlessDevServer } = await import(path.join(W, "tools/openclinxr/evidence/lib/portless-server.ts"));
await mkdir(out, { recursive: true });
await mkdir(path.join(out, "png"), { recursive: true });
await mkdir(path.join(out, "rt"), { recursive: true });
const server = await spawnPortlessDevServer({ filter: "@openclinxr/ui-xr", cwd: W, readyTimeoutMs: 180_000 });
const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const bench: any = { slug, view: VIEW, variants: {}, draws: {} };
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(1_800_000);
  page.on("pageerror", (e: Error) => console.log("pageerror", e.message.slice(0, 400)));
  page.on("console", (m: any) => { if (m.type() === "error" || /THREE|WebGL|shader|strand/i.test(m.text())) console.log("console", m.text().slice(0, 900)); });
  await page.addInitScript(`(()=>{let v=0;window.__virtFreeze=false;window.__virtStep=(ms)=>{v+=ms};window.__virtNow=()=>v;performance.now=()=>v;window.__openClinXrPinMixerTimeSeconds=0;window.__openClinXrPinPhaseOffsetMs=480})()`);
  const url = `${server.url}?scenarioId=ed_chest_pain_priority_v1&capture=scene-only&hair=strand&hairShading=advanced&openclinxrDeterministicCapture=1`;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction("(()=>{const e=window.__openClinXrSceneAssetEvidence;return e&&e.pendingCount===0&&e.loadedCount>0})()", undefined, { timeout: 180_000 });
  await page.waitForTimeout(6000);
  await page.evaluate(`window.__virtFreeze=true`);
  for (let i = 0; i < 12; i++) { await page.evaluate(`window.__virtStep(1000/60)`); await page.waitForTimeout(60); }
  const info: any = await page.evaluate(`(()=>{const scene=window.__openClinXrDebugScene;let actor;scene.traverse(o=>{if(String(o.userData?.openClinXrAssetPath||"").includes(${JSON.stringify(stem)}))actor=o});
    if(!actor)return{error:"no actor"};let bone,strand;actor.traverse(o=>{if(o.isBone&&/^head$/i.test(o.name))bone=o;if(o.name==="strand_hair")strand=o});
    window.__h={bone,strand};const prev=scene.onBeforeRender;scene.onBeforeRender=function(r,...a){window.__h.r=r;const t=performance.now();prev?.call(this,r,...a);window.__h.ms=performance.now()-t};return{strand:!!strand,api:typeof strand?.userData?.strandHairApi?.setTransportVariant}})()`);
  console.log("strand", JSON.stringify(info));
  if (info?.error || info?.api !== "function") throw new Error(`strand/setTransportVariant unavailable: ${JSON.stringify(info)}`);

  // Effective-light export (S3): ancestor visibility + camera-layer test.
  const lightsExport: any = await page.evaluate(`(()=>{const scene=window.__openClinXrDebugScene;const cam=window.__openClinXrDebugHoldCamera;
    const ancVisible=(o)=>{for(let n=o;n;n=n.parent){if(!n.visible)return false}return true};
    const chainName=(o)=>{const p=[];for(let n=o;n;n=n.parent)p.unshift(n.name||n.type);return p.join("/")};
    const lightRec=(o)=>{const e={type:o.type,name:o.name||"",intensity:o.intensity,visible:o.visible,ancestorVisible:ancVisible(o),
      layersMask:(o.layers?o.layers.mask:null),layersTestCamera:(cam&&cam.layers)?!!o.layers.test(cam.layers):null,path:chainName(o)};
      try{e.color=o.color.toArray()}catch{}
      try{e.hex=o.color.getHexString()}catch{}
      try{const p=new (o.position.constructor)();o.getWorldPosition(p);e.worldPosition=p.toArray()}catch{}
      if(o.target){try{const t=new (o.target.position.constructor)();o.target.getWorldPosition(t);e.targetWorldPosition=t.toArray()}catch{}}
      if(o.groundColor){try{e.groundColor=o.groundColor.toArray()}catch{} try{e.groundHex=o.groundColor.getHexString()}catch{}}
      if("distance" in o)e.distance=o.distance; if("decay" in o)e.decay=o.decay; if("angle" in o)e.angle=o.angle; if("penumbra" in o)e.penumbra=o.penumbra;
      if(o.shadow)e.castShadow=!!o.shadow.castShadow; return e};
    const naive=[],effective=[];
    scene.traverse(o=>{if(o.isLight){const r=lightRec(o);naive.push(r);if(r.visible&&r.ancestorVisible&&r.layersTestCamera!==false)effective.push(r)}});
    return{naive,effective}})()`);
  await writeFile(path.join(out, "lights-effective.json"), JSON.stringify(lightsExport, null, 1));
  bench.lights = { naive: lightsExport.naive.length, effective: lightsExport.effective.length };
  console.log("lights naive/effective", bench.lights);

  // Frozen snapshot install (A29 atomic path, same as live-clinic-a28).
  const frozenBin = await readFile(guidesBin);
  const snapResult: any = await page.evaluate((args: any) => {
    const strand = (window as any).__h.strand;
    const api = strand?.userData?.strandHairApi;
    if (!api?.installFrozenGuides) return { error: "no installFrozenGuides" };
    const bin = Uint8Array.from(atob(args.b64), (c: string) => c.charCodeAt(0));
    const guides = new Float32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
    try {
      const installed = api.installFrozenGuides({
        guides, expectedSha1: args.expectedSha1,
        capsulesPacked: args.capsulesPacked ?? undefined,
        groomMatrixWorld: args.groomMatrixWorld ?? undefined,
        bodyProjection: args.bodyProjection ?? undefined,
      });
      return { sha1: installed.sha1, densityGuideSha1: installed.densityGuideSha1, guideRevision: installed.guideRevision, densityRevision: installed.densityRevision };
    } catch (e) { return { error: String((e as Error)?.message ?? e) }; }
  }, {
    b64: frozenBin.toString("base64"),
    expectedSha1: clinicRec.sha1,
    capsulesPacked: clinicRec.capsulesInfo?.packed ?? null,
    groomMatrixWorld: clinicRec.capsulesInfo?.groomMatrixWorld ?? null,
    bodyProjection: clinicRec.capsulesInfo?.bodyProjection ?? null,
  });
  if (snapResult?.error) throw new Error(`frozen install: ${snapResult.error}`);
  if (snapResult.sha1 !== clinicRec.sha1) throw new Error(`installed sha1 drift ${snapResult.sha1} — refusing`);
  if (snapResult.densityGuideSha1 !== snapResult.sha1) throw new Error(`density provenance mismatch — refusing`);
  bench.frozen = snapResult;
  console.log("frozen install", JSON.stringify(snapResult));

  // Frozen camera for the single view.
  await page.evaluate(`(()=>{const f=${JSON.stringify(frozenCam)};const c=window.__openClinXrDebugCamera.clone(false);
    c.position.set(f.position[0],f.position[1],f.position[2]);c.quaternion.set(f.quaternion[0],f.quaternion[1],f.quaternion[2],f.quaternion[3]);
    c.fov=f.fov;c.near=0.02;c.aspect=1280/1000;c.updateProjectionMatrix();c.updateMatrixWorld(true);window.__openClinXrDebugHoldCamera=c})()`);
  await page.waitForTimeout(700);

  const applyVariant = async (id: string) => {
    const spec = VARIANTS[id];
    const res: any = await page.evaluate((s: any) => {
      const strand = (window as any).__h.strand;
      const api = strand.userData.strandHairApi;
      const out = api.setTransportVariant(s);
      // Verify every bound slot material actually received this field.
      const slots: any[] = [];
      strand.traverse((o: any) => { if (o.isMesh && o.material?.uniforms?.uGuideTex) slots.push(o); });
      const slotCheck = slots.map((o: any) => {
        const u = o.material.uniforms;
        const img = u.uIndirectTex?.value?.image;
        return {
          tex: img ? [img.width, img.height, img.depth] : null,
          min: u.uIndirectMin?.value?.toArray?.() ?? null,
          size: u.uIndirectSize?.value?.toArray?.() ?? null,
          on: u.uIndirectOn?.value ?? null,
        };
      });
      return { ...out, revisionDiag: api.diagnostics().transportRevision, diagnostics: api.diagnostics(), slotCheck };
    }, spec);
    if (res?.error) throw new Error(`variant ${id}: ${res.error}`);
    if (res.revisionDiag !== res.revision) throw new Error(`variant ${id}: stale revision diag=${res.revisionDiag} res=${res.revision} — refusing`);
    for (const sc of res.slotCheck) {
      if (!sc.tex || sc.tex[0] !== res.grid.nx || sc.tex[1] !== res.grid.ny || sc.tex[2] !== res.grid.nz) {
        throw new Error(`variant ${id}: slot texture dims ${JSON.stringify(sc.tex)} != grid ${res.grid.nx}x${res.grid.ny}x${res.grid.nz} — refusing`);
      }
      if (Math.abs(sc.min[0] - res.grid.min[0]) > 1e-9 || Math.abs(sc.min[1] - res.grid.min[1]) > 1e-9 || Math.abs(sc.min[2] - res.grid.min[2]) > 1e-9) {
        throw new Error(`variant ${id}: slot uIndirectMin ${JSON.stringify(sc.min)} != grid min ${JSON.stringify(res.grid.min)} (shifted sampling without matching metadata) — refusing`);
      }
    }
    bench.variants[id] = {
      spec, revision: res.revision, cacheKey: res.cacheKey, cellM: res.cellM, originShiftM: res.originShiftM,
      reconstructionMode: res.reconstructionMode, phaseAnchorShiftM: res.phaseAnchorShiftM, phases: res.phases,
      constantIndirectRgb: res.constantIndirectRgb, grid: res.grid, energy: res.energy, elapsedMs: res.elapsedMs,
      integralKappaVolume: undefined, diagnostics: {
        transportRevision: res.diagnostics.transportRevision, transportCacheKey: res.diagnostics.transportCacheKey,
        indirectGrid: res.diagnostics.indirectGrid, indirectMeanY: res.diagnostics.indirectMeanY,
        transportBoundaryAxes: res.diagnostics.transportBoundaryAxes, transportAlbedo: res.diagnostics.transportAlbedo,
        transportEnergy: res.diagnostics.transportEnergy, densityGrid: res.diagnostics.densityGrid,
        densityIntegratedWeight: res.diagnostics.densityIntegratedWeight,
        densityGuideSha1: res.diagnostics.densityGuideSha1, guideSha1: res.diagnostics.guideSha1,
        densityRevision: res.diagnostics.densityRevision, transportFrame: res.diagnostics.transportFrame,
        transportCellM: res.diagnostics.transportCellM, transportConstantIndirectRgb: res.diagnostics.transportConstantIndirectRgb,
        resolvedFrame: res.diagnostics.resolvedFrame,
        transportReconstructionMode: res.diagnostics.transportReconstructionMode,
        transportPhaseAnchorShiftM: res.diagnostics.transportPhaseAnchorShiftM,
        transportPhases: res.diagnostics.transportPhases,
      },
      slots: res.slotCheck.length,
    };
    console.log("variant", id, "mode", res.reconstructionMode, "rev", res.revision, "grid", `${res.grid.nx}x${res.grid.ny}x${res.grid.nz}@${res.grid.cellM}`, "const", JSON.stringify(res.constantIndirectRgb), "solveMs", Math.round(res.elapsedMs));
    return res;
  };

  const setDrawUniforms = async (mode: number, dbg: number) => {
    await page.evaluate(({ mode, dbg }: { mode: number; dbg: number }) => {
      const strand = (window as any).__h.strand;
      strand.traverse((o: any) => {
        if (o.isMesh && o.material?.uniforms?.uGuideTex) {
          o.material.uniforms.uTransportMode.value = mode;
          o.material.uniforms.uDebugModeAdv.value = dbg;
        }
      });
    }, { mode, dbg });
  };

  const manualRenderStall = async () => {
    await page.evaluate(`(()=>{const r=window.__h?.r;const scene=window.__openClinXrDebugScene;const cam=window.__openClinXrDebugHoldCamera;if(!r||!scene||!cam)return;try{if(!window.__a36LoopStopped){window.__a36LoopStopped=true;r.setAnimationLoop(null);}r.render(scene,cam);const gl=r.getContext();const px=new Uint8Array(4);gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px);}catch(e){}})()`);
  };

  // ---- PNG phase (full scene, native resolved beauty) ----
  if (WANT_PNG) {
    for (const id of wanted) {
      await applyVariant(id);
      await setDrawUniforms(3, 0);
      await page.waitForTimeout(350);
      await manualRenderStall();
      const file = path.join(out, "png", `${id}-combined.png`);
      await page.screenshot({ path: file, timeout: 120_000 });
      console.log("png", file);
      if ((id === "single10" || id === "c0") && !SMOKE) {
        for (const [name, mode] of [["direct", 1], ["secondary", 2]] as [string, number][]) {
          await setDrawUniforms(mode, 0);
          await page.waitForTimeout(350);
          await manualRenderStall();
          await page.screenshot({ path: path.join(out, "png", `single10-${name}.png`), timeout: 120_000 });
          console.log("png", name);
        }
        await setDrawUniforms(3, 0);
      }
    }
  }

  // ---- RT diagnostics phase (hair-only linear) ----
  if (WANT_RT) {
    const setup: any = await page.evaluate(`(async()=>{
      const r=window.__h.r, scene=window.__openClinXrDebugScene, strand=window.__h.strand;
      if(!window.__a36Three){
        const resUrls=performance.getEntriesByType("resource").map(e=>e.name).filter(n=>n.includes("three")&&n.includes(".js"));
        const urls=[...resUrls,"/node_modules/.vite/deps/three.js","/node_modules/three/build/three.module.js"];
        for(const u of urls){ try{ const mod=await import(u); if(mod.WebGLRenderTarget){ window.__a36Three=mod; break; } }catch(e){} }
        if(!window.__a36Three) return {error:"no three module for WebGLRenderTarget"};
      }
      const THREE=window.__a36Three;
      scene.background=null;
      try{r.setClearColor(new THREE.Color(0,0,0),0)}catch(e){}
      let hidden=0; const hiddenList=[];
      scene.traverse(o=>{ if(o.isMesh){ let inStrand=false; for(let n=o;n;n=n.parent){ if(n.name==="strand_hair"){inStrand=true;break} }
        const isRibbon=inStrand && !!o.material?.uniforms?.uGuideTex;
        if(!isRibbon){ hiddenList.push([o.uuid,o.visible]); if(o.visible){o.visible=false;hidden++} } }});
      window.__a36Hidden=hiddenList;
      try{r.setAnimationLoop(null)}catch(e){}
      strand.traverse(o=>{ if(o.isMesh&&o.material?.uniforms?.uGuideTex){ o.material.toneMapped=false; o.material.alphaToCoverage=false; o.material.needsUpdate=true; }});
      r.toneMapping=0;
      if(!window.__a36RT){
        const rt=new THREE.WebGLRenderTarget(${RT_W},${RT_H},{type:THREE.HalfFloatType});
        rt.texture.minFilter=THREE.NearestFilter; rt.texture.magFilter=THREE.NearestFilter;
        window.__a36RT=rt;
      }
      return {rt:[window.__a36RT.width,window.__a36RT.height],hidden};
    })()`);
    if (setup?.error) throw new Error(`RT setup: ${setup.error}`);
    console.log("RT setup", JSON.stringify(setup));

    for (const id of wanted) {
      await applyVariant(id);
      bench.draws[id] = {};
      for (const d of drawsFor(id)) {
        await setDrawUniforms(d.mode, d.dbg);
        const t0 = Date.now();
        await page.evaluate(`(()=>{const r=window.__h.r,scene=window.__openClinXrDebugScene,cam=window.__openClinXrDebugHoldCamera,rt=window.__a36RT;r.setRenderTarget(rt);r.render(scene,cam);r.setRenderTarget(null);})()`);
        const TILE_ROWS = 250;
        const chunks: Buffer[] = [];
        for (let y0 = 0; y0 < RT_H; y0 += TILE_ROWS) {
          const th = Math.min(TILE_ROWS, RT_H - y0);
          const tile: any = await page.evaluate((a: { y0: number; th: number; w: number }) => {
            const r = (window as any).__h.r, rt = (window as any).__a36RT;
            const buf = new Uint16Array(a.w * a.th * 4);
            r.readRenderTargetPixels(rt, 0, a.y0, a.w, a.th, buf);
            const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
            let bin = "";
            for (let i = 0; i < u8.length; i += 16384) bin += String.fromCharCode(...u8.subarray(i, i + 16384));
            return { b64: bin };
          }, { y0, th, w: RT_W });
          chunks.push(Buffer.from(String(tile.b64), "latin1"));
        }
        const data = Buffer.concat(chunks);
        const expectBytes = RT_W * RT_H * 4 * 2;
        if (data.byteLength !== expectBytes) throw new Error(`RT ${id}/${d.name} byte mismatch ${data.byteLength} != ${expectBytes}`);
        const file = path.join(out, "rt", `${id}-${d.name}.halfbin`);
        await writeFile(file, data);
        const sha = createHash("sha256").update(data).digest("hex");
        bench.draws[id][d.name] = { file: path.basename(file), bytes: data.byteLength, sha256: sha, mode: d.mode, dbg: d.dbg, renderMs: Date.now() - t0, width: RT_W, height: RT_H, format: "RGBA half-float bits, BOTTOM-origin rows, scene-linear (NoToneMapping, explicit RT)" };
        console.log("rt", id, d.name, data.byteLength, sha.slice(0, 12), `${Date.now() - t0}ms`);
      }
    }
  }
  // ---- A37 fourfold linear crown tile (resolved-path verification) ----
  // Renders the same hair-only setup into a 5120x4000 HalfFloat RT and reads
  // back ONLY the crown tile (+16 native px halo), bottom-origin rows.
  if (process.env.A37_HIRES === "1" && WANT_RT) {
    const hiresIds = (process.env.A37_HIRES_VARIANTS || "single10,phase8").split(",").map((s) => s.trim()).filter(Boolean);
    const setupHi: any = await page.evaluate(`(async()=>{
      const THREE=window.__a36Three; const r=window.__h.r;
      if(!window.__a37HiRT){
        const rt=new THREE.WebGLRenderTarget(5120,4000,{type:THREE.HalfFloatType});
        rt.texture.minFilter=THREE.NearestFilter; rt.texture.magFilter=THREE.NearestFilter; rt.samples=0;
        window.__a37HiRT=rt;
      }
      return {w:window.__a37HiRT.width,h:window.__a37HiRT.height};
    })()`);
    if (setupHi?.error) throw new Error(`hires setup: ${setupHi.error}`);
    bench.hires = {};
    for (const id of hiresIds) {
      if (!wanted.includes(id)) { console.log("hires skip (not in wanted)", id); continue; }
      await applyVariant(id);
      await setDrawUniforms(3, 0);
      const t0 = Date.now();
      await page.evaluate(`(()=>{const r=window.__h.r,scene=window.__openClinXrDebugScene,cam=window.__openClinXrDebugHoldCamera,rt=window.__a37HiRT;r.setRenderTarget(rt);r.render(scene,cam);r.setRenderTarget(null);})()`);
      // Crown box native x540:700,y327:423 (top-origin) + 16px halo, scale 4.
      const tile = { x0: (540 - 16) * 4, yTop0: 327 - 16, w: (160 + 32) * 4, h: (96 + 32) * 4 };
      const y0Bottom = 4000 - (tile.yTop0 + tile.h / 4) * 4;
      const chunksHi: Buffer[] = [];
      const ROWS = 128;
      for (let dy = 0; dy < tile.h; dy += ROWS) {
        const th = Math.min(ROWS, tile.h - dy);
        const part: any = await page.evaluate((a: { x0: number; y0: number; w: number; th: number }) => {
          const r = (window as any).__h.r, rt = (window as any).__a37HiRT;
          const buf = new Uint16Array(a.w * a.th * 4);
          r.readRenderTargetPixels(rt, a.x0, a.y0, a.w, a.th, buf);
          const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
          let bin = "";
          for (let i = 0; i < u8.length; i += 16384) bin += String.fromCharCode(...u8.subarray(i, i + 16384));
          return { b64: bin };
        }, { x0: tile.x0, y0: y0Bottom + dy, w: tile.w, th });
        chunksHi.push(Buffer.from(String(part.b64), "latin1"));
      }
      const dataHi = Buffer.concat(chunksHi);
      const expectHi = tile.w * tile.h * 4 * 2;
      if (dataHi.byteLength !== expectHi) throw new Error(`hires tile ${id} byte mismatch ${dataHi.byteLength} != ${expectHi}`);
      const fileHi = path.join(out, "rt", `hires4-${id}-crown.halfbin`);
      await writeFile(fileHi, dataHi);
      const shaHi = createHash("sha256").update(dataHi).digest("hex");
      bench.hires[id] = { file: path.basename(fileHi), bytes: dataHi.byteLength, sha256: shaHi, tile: { ...tile, y0Bottom, scale: 4 }, renderMs: Date.now() - t0, format: "RGBA half-float bits, crown tile +16 native px halo, BOTTOM-origin rows within tile, scene-linear hair-only" };
      console.log("hires", id, dataHi.byteLength, shaHi.slice(0, 12), `${Date.now() - t0}ms`);
    }
  }
  await writeFile(path.join(out, "bench-a37.json"), JSON.stringify(bench, null, 1));
  console.log("A37_CAPTURE_DONE", out);
} finally {
  await browser.close();
  await stopPortlessDevServer(server.proc);
}
