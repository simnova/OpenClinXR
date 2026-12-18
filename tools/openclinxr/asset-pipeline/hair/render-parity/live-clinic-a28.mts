// A27 clinic capture (repaired from live-clinic-a26.mts):
//  - single clean shotPNG (the A26 committed copy had a duplicated malformed tail), validated argv/env at startup before any heavy import
//  - freeze protocol: recordClinicInfo exports the settled guides/capsules/groom matrix ONCE; that bin then becomes the
//    snapshot injected into this and later sessions (A28_GUIDES_BIN), with a restore wrapper preventing sim advancement
//    between beauty, controls, masks and landmarks
//  - light-component dump (types/colours/intensities/positions/targets, renderer tone mapping/exposure/output space)
//  - app-geometry landmarks (>=32 distributed children incl. hanging posterior strands, root/mid/tip, projected at 1280 and 5120)
//  - component controls via uniforms (noshadow/notrans/noskull/visoff + uDebugModeAdv direct/ambient/reflection/transmission/OD/skull/ambvis maps)
//  - matched mode (A28_MATCHED_RT=1): explicit HalfFloat WebGLRenderTarget at 5120x4000, hair-only on black,
//    linear readback in tiles (no compositor screenshots, no magenta surface), camera matrices recorded
// Usage: CLINIC_CAMJSON=.. LANDMARKS_JSON=.. A28_SHADING=advanced tsx live-clinic-a27.mts <out> <scenario> <stem>
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { recordClinicInfo } from "./clinic-info-a26.mts";

const [out = "", sc = "", stem = ""] = process.argv.slice(2);
const camPath = process.env.CLINIC_CAMJSON || "";
const lmPath = process.env.LANDMARKS_JSON || "";
const guidesBinPath = process.env.A28_GUIDES_BIN || "";
if (!out || !sc || !stem) { console.error("usage: live-clinic-a27.mts <out> <scenario> <stem> (CLINIC_CAMJSON + LANDMARKS_JSON required)"); process.exit(2); }
if (!lmPath || !existsSync(lmPath)) { console.error(`LANDMARKS_JSON missing/unreadable: ${lmPath}`); process.exit(2); }
if (guidesBinPath && !existsSync(guidesBinPath)) { console.error(`A28_GUIDES_BIN missing: ${guidesBinPath}`); process.exit(2); }
let frozen: any = null;
if (camPath && existsSync(camPath)) { try { frozen = JSON.parse(readFileSync(camPath, "utf8")); } catch { frozen = null; } }
const LANDMARKS: Record<string, [number, number, number]> = JSON.parse(readFileSync(lmPath, "utf8"));
const VIEWS = ((process.env.A28_VIEWS || process.env.A18_VIEWS || "front,front34,profile_p,profile_m,rear34,rear").split(",").map((s: string) => s.trim()).filter(Boolean)) as unknown as readonly string[];
const YAW_DEG: Record<string, number> = { front: 0, front34: 45, profile_p: 90, profile_m: -90, rear34: 135, rear: 180 };
const MATCHED_RT = process.env.A28_MATCHED_RT === "1";
const MW = Number(process.env.A28_MATCHED_W || 5120), MH = Number(process.env.A28_MATCHED_H || 4000);
const VW0 = Number(process.env.A28_VIEWPORT_W || 1280), VH0 = Number(process.env.A28_VIEWPORT_H || 1000);
const VW = MATCHED_RT ? MW : VW0, VH = MATCHED_RT ? MH : VH0;
const SHADING = process.env.A28_SHADING || process.env.A26_SHADING || "legacy";
const EXTRA_QS = process.env.A28_EXTRA_QS || process.env.A26_EXTRA_QS || "";
const CONTROLS = process.env.A28_CONTROLS || "basic";
// A32 S1 frozen-scene exporter + S3 native depth mask (diagnostic hooks only;
// default off preserves every pre-A32 capture path byte-for-byte).
const A32_EXPORT = process.env.A32_EXPORT === "1";
const A32_DEPTH_MASK = process.env.A32_DEPTH_MASK === "1";
// A33 S0: synthetic depth-mask demonstration (transparent non-depth quad,
// opaque quad, hidden-slot+visible-slot mesh) inserted before the swap.
const A33_DEPTH_DEMO = process.env.A33_DEPTH_DEMO === "1";

const W = process.cwd();
const { chromium } = await import(path.join(W, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));
const { spawnPortlessDevServer, stopPortlessDevServer } = await import(path.join(W, "tools/openclinxr/evidence/lib/portless-server.ts"));
await mkdir(out, { recursive: true });
const server = await spawnPortlessDevServer({ filter: "@openclinxr/ui-xr", cwd: W, readyTimeoutMs: 180_000 });
const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const res: any[] = [];
try {
  // Matched RT: keep the compositor canvas at 1280x1000 (same 1.28 aspect as
  // 5120x4000) — a 5120 canvas in HDRI mode only queues giant env frames and
  // starves the RT draw (measured A27: zero RT frames at 5120 canvas).
  const page = await browser.newPage({ viewport: { width: MATCHED_RT ? 1280 : VW, height: MATCHED_RT ? 1000 : VH }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(1_800_000);
  page.on("pageerror", (e: Error) => console.log("pageerror", e.message.slice(0, 400)));
  page.on("console", (m: any) => { if (m.type() === "error" || /THREE|WebGL|shader|strand/i.test(m.text())) console.log("console", m.text().slice(0, 900)); });
  await page.addInitScript(`(()=>{let v=0;window.__virtFreeze=false;window.__virtStep=(ms)=>{v+=ms};window.__virtNow=()=>v;performance.now=()=>v;window.__openClinXrPinMixerTimeSeconds=0;window.__openClinXrPinPhaseOffsetMs=480})()`);
  await page.goto(`${server.url}?scenarioId=${sc}&capture=scene-only&hair=strand&hairShading=${SHADING}${EXTRA_QS}&openclinxrDeterministicCapture=1`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction("(()=>{const e=window.__openClinXrSceneAssetEvidence;return e&&e.pendingCount===0&&e.loadedCount>0})()", undefined, { timeout: 180_000 });
  await page.waitForTimeout(6000);
  await page.evaluate(`window.__virtFreeze=true`);
  for (let i = 0; i < 12; i++) { await page.evaluate(`window.__virtStep(1000/60)`); await page.waitForTimeout(60); }
  const info = await page.evaluate(`(()=>{const scene=window.__openClinXrDebugScene;let actor;scene.traverse(o=>{if(String(o.userData?.openClinXrAssetPath||"").includes(${JSON.stringify(stem)}))actor=o});
    if(!actor)return{error:"no actor"};let bone,strand,cards=[];actor.traverse(o=>{if(o.isBone&&/^head$/i.test(o.name))bone=o;if(o.name==="strand_hair")strand=o;if(o.isMesh&&/fitted_hair/.test(o.material.name))cards.push(o.name+":"+o.visible)});
    window.__h={bone,strand};const prev=scene.onBeforeRender;scene.onBeforeRender=function(r,...a){window.__h.r=r;const t=performance.now();prev?.call(this,r,...a);window.__h.ms=performance.now()-t};return{strand:!!strand,cards,assetPath:String(actor.userData?.openClinXrAssetPath||"")}})()`);
  console.log("strand", JSON.stringify(info)); if ((info as any).error) throw new Error("no actor");
  await writeFile(path.join(out, "session-info.json"), JSON.stringify({ scenario: sc, stem, ...info }, null, 1));

  // Light-component dump for the S2 diagnostic record.
  const lightsInfo: any = await page.evaluate(`(()=>{const scene=window.__openClinXrDebugScene;const r=window.__h.r;const lights=[];
    scene.traverse(o=>{if(o.isLight){const e={type:o.type,name:o.name||"",intensity:o.intensity};try{e.color=o.color.toArray()}catch{}try{e.hex=o.color.getHexString()}catch{}
      try{const p=new (o.position.constructor)();o.getWorldPosition(p);e.worldPosition=p.toArray()}catch{}
      if(o.target){try{e.targetPosition=o.target.position.toArray()}catch{}}lights.push(e)}});
    return{lights,renderer:r?{toneMapping:r.toneMapping,toneMappingExposure:r.toneMappingExposure,outputColorSpace:String(r.outputColorSpace)}:null,sceneBackground:scene.background?String(scene.background.type||typeof scene.background):null}})()`);
  await writeFile(path.join(out, "lights.json"), JSON.stringify(lightsInfo, null, 1));
  console.log("lights", JSON.stringify(lightsInfo).slice(0, 800));

  const flexDeg = Number(process.env.A28_FLEX_DEG || process.env.A13_FLEX_DEG || process.env.A12_FLEX_DEG || 0);
  if (flexDeg) {
    const flexInfo: any = await page.evaluate(`(()=>{const h=window.__h,head=h.bone,strand=h.strand;
      let actor=strand; while(actor.parent && !actor.userData?.openClinXrAssetPath) actor=actor.parent;
      const up=[]; for(let n=head;n;n=n.parent){ if(n.isBone) up.push(n); if(n===actor) break; }
      const chain=up.reverse().filter(b=>b===head||String(b.name).toLowerCase().startsWith("neck"));
      if(!chain.length||chain[chain.length-1]!==head) return {error:"no neck/head chain"};
      actor.updateMatrixWorld(true);
      const V=head.position.constructor,Q=head.quaternion.constructor;
      const e=head.matrixWorld.elements;
      const lateral=new V(e[0],e[1],e[2]).normalize();
      const perRad=${flexDeg}*Math.PI/180/chain.length;
      const base=chain.map(b=>({bone:b,name:b.name,pos:b.position.toArray(),quat:b.quaternion.toArray(),scl:b.scale.toArray()}));
      const refreshAll=()=>{ actor.updateMatrixWorld(true); actor.traverse(o=>{ if(o.isSkinnedMesh){ try{o.skeleton.update();}catch(err){} } }); };
      const applyFlex=(fl)=>{
        for(const ent of fl){ ent.bone.position.set(ent.pos[0],ent.pos[1],ent.pos[2]); ent.bone.scale.set(ent.scl[0],ent.scl[1],ent.scl[2]); ent.bone.quaternion.set(ent.quat[0],ent.quat[1],ent.quat[2],ent.quat[3]); }
        for(const b of chain){
          b.updateWorldMatrix(true,false);
          const pw=new Q(), bw=new Q(), tv=new V(), ts=new V();
          if(b.parent) b.parent.matrixWorld.decompose(tv,pw,ts);
          b.matrixWorld.decompose(tv,bw,ts);
          const dq=new Q().setFromAxisAngle(lateral,perRad);
          b.quaternion.copy(pw.clone().invert().multiply(dq).multiply(bw));
        }
        refreshAll();
      };
      const fl=base.map(en=>({bone:en.bone,name:en.name,pos:en.pos,quat:en.quat,scl:en.scl}));
      // A29 flex fix: record the NEUTRAL head world quaternion, apply the
      // flex ONCE, then snapshot the FLEXED bone locals. The A28 callback
      // re-installed the original (neutral) locals every frame before
      // rendering, so neutral/flex captures had identical head matrices.
      const neutralHeadQuat=head.getWorldQuaternion(new Q()).toArray();
      applyFlex(fl);
      const flexed=chain.map(b=>({bone:b,name:b.name,pos:b.position.toArray(),quat:b.quaternion.toArray(),scl:b.scale.toArray()}));
      const flexedHeadQuat=head.getWorldQuaternion(new Q()).toArray();
      const flexAngleDeg=Math.acos(Math.min(1,Math.abs(flexedHeadQuat[0]*neutralHeadQuat[0]+flexedHeadQuat[1]*neutralHeadQuat[1]+flexedHeadQuat[2]*neutralHeadQuat[2]+flexedHeadQuat[3]*neutralHeadQuat[3])))*2*180/Math.PI;
      window.__flexChain=flexed; window.__flexActor=actor; window.__flexDeg=${flexDeg};
      window.__flexNeutralHeadQuat=neutralHeadQuat;
      const scene=window.__openClinXrDebugScene; const prev=scene.onBeforeRender;
      scene.onBeforeRender=function(r,s,c,...rest){
        const f2=globalThis.__flexChain;
        if(f2){ for(const en of f2){ en.bone.position.set(en.pos[0],en.pos[1],en.pos[2]); en.bone.scale.set(en.scl[0],en.scl[1],en.scl[2]); en.bone.quaternion.set(en.quat[0],en.quat[1],en.quat[2],en.quat[3]); }
          const a=globalThis.__flexActor; if(a){ a.updateMatrixWorld(true); a.traverse(o=>{ if(o.isSkinnedMesh){ try{o.skeleton.update();}catch(err){} } }); } }
        return prev&&prev.call(this,r,s,c,...rest); };
      return {flexDeg:${flexDeg},chain:chain.map(b=>b.name),flexAngleDeg:+flexAngleDeg.toFixed(3),neutralHeadQuat,flexedHeadQuat}; })()`);
    console.log("flex", JSON.stringify(flexInfo));
    if (flexInfo?.error) throw new Error(`flex: ${flexInfo.error}`);
    // A29: a nominal flex with unchanged head orientation is a failed capture.
    const fa = Number((flexInfo as any)?.flexAngleDeg);
    if (!(fa >= 11 && fa <= 13)) throw new Error(`flex: measured head angle ${fa}deg outside 12±1 — refusing nominal capture`);
    for (let i = 0; i < 6; i++) { await page.evaluate(`window.__virtStep(1000/60)`); await page.waitForTimeout(90); }
  }

  // Freeze export (guides/capsules/groom matrix) once, before any beauty shot.
  let frozenBin: Buffer | null = null;
  let frozenSha1 = "";
  let frozenCapsulesInfo: any = null;
  if (process.env.A28_FREEZE_EXPORT === "1" || guidesBinPath) {
    if (process.env.A28_FREEZE_EXPORT !== "1") {
      // injection-only session: snapshot comes from the supplied bin below
    } else {
      await recordClinicInfo(page, out);
      frozenBin = await readFile(path.join(out, "guides-clinic.bin"));
      const summary = JSON.parse(await readFile(path.join(out, "guides-clinic.json"), "utf8"));
      frozenCapsulesInfo = summary.capsulesInfo ?? null;
      frozenSha1 = String(summary.sha1 || "");
      const expect = createHash("sha1").update(frozenBin).digest("hex");
      if (frozenSha1 && expect !== frozenSha1) throw new Error(`frozen bin sha1 ${expect} != recorded ${frozenSha1}`);
      frozenSha1 = expect;
      console.log("frozen guides", frozenSha1, frozenBin.byteLength);
    }
  }
  if (guidesBinPath) {
    frozenBin = await readFile(guidesBinPath);
    frozenSha1 = createHash("sha1").update(frozenBin).digest("hex");
    console.log("injecting frozen guides", guidesBinPath, frozenSha1, frozenBin.byteLength);
    // A29: the recorded capsules/groom/projection beside the bin install with it.
    const beside = path.join(path.dirname(guidesBinPath), "guides-clinic.json");
    if (existsSync(beside)) {
      try {
        const rec = JSON.parse(readFileSync(beside, "utf8"));
        if (rec?.sha1 !== frozenSha1) throw new Error(`guides-clinic.json sha1 ${rec?.sha1} != bin ${frozenSha1} — refusing`);
        frozenCapsulesInfo = rec.capsulesInfo ?? null;
      } catch (e) {
        if ((e as Error).message.includes("refusing")) throw e;
        console.log("guides-clinic.json beside bin unreadable, installing guides only:", String(e).slice(0, 200));
      }
    }
  }

  // A29: install the frozen snapshot through the runtime's atomic operation
  // (guides + capsules + groom transform + immediate density rebake +
  // provenance). The A28 texture-only injection plus per-frame byte restore
  // left stale optical density behind (densityRevision=0 in replay evidence).
  const installArgs = {
    b64: frozenBin ? frozenBin.toString("base64") : "",
    expectedSha1: frozenSha1 || undefined,
    capsulesPacked: frozenCapsulesInfo?.packed ?? null,
    groomMatrixWorld: frozenCapsulesInfo?.groomMatrixWorld ?? null,
    bodyProjection: frozenCapsulesInfo?.bodyProjection ?? null,
  };
  const snapResult: any = await page.evaluate((args: any) => {
    const strand = (window as any).__h.strand;
    const api = strand?.userData?.strandHairApi;
    if (!api?.installFrozenGuides) return { error: "no strandHairApi.installFrozenGuides on strand group" };
    let guides: Float32Array;
    if (args.b64) {
      const bin = Uint8Array.from(atob(args.b64), (c: string) => c.charCodeAt(0));
      if (bin.byteLength % 4 !== 0) return { error: `guides bin size ${bin.byteLength} not multiple of 4` };
      guides = new Float32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
    } else {
      let mesh: any = null; strand.traverse((o: any) => { if (!mesh && o.isMesh && o.material?.uniforms?.uGuideTex) mesh = o; });
      if (!mesh) return { error: "no guide mesh" };
      guides = Float32Array.from(mesh.material.uniforms.uGuideTex.value.image.data);
    }
    try {
      const installed = api.installFrozenGuides({
        guides,
        expectedSha1: args.expectedSha1,
        capsulesPacked: args.capsulesPacked ?? undefined,
        groomMatrixWorld: args.groomMatrixWorld ?? undefined,
        bodyProjection: args.bodyProjection ?? undefined,
      });
      return { sha1: installed.sha1, densityGuideSha1: installed.densityGuideSha1, guideRevision: installed.guideRevision, densityRevision: installed.densityRevision, diagnostics: api.diagnostics() };
    } catch (e) {
      return { error: String((e as Error)?.message ?? e) };
    }
  }, installArgs);
  if ((snapResult as any)?.error) throw new Error(`frozen install: ${(snapResult as any).error}`);
  if (frozenSha1 && snapResult.sha1 !== frozenSha1) throw new Error(`installed sha1 ${snapResult.sha1} != frozen bin ${frozenSha1} — refusing drifted freeze`);
  if (snapResult.densityGuideSha1 !== snapResult.sha1) throw new Error(`density provenance mismatch: densityGuideSha1 ${snapResult.densityGuideSha1} != drawn ${snapResult.sha1} — refusing incoherent freeze`);
  frozenSha1 = snapResult.sha1;
  await writeFile(path.join(out, "frozen-guides.json"), JSON.stringify({ sha1: frozenSha1, source: guidesBinPath || (frozenBin ? "freeze-export" : "live-snapshot"), bytes: frozenBin?.byteLength ?? null, densityGuideSha1: snapResult.densityGuideSha1, guideRevision: snapResult.guideRevision, densityRevision: snapResult.densityRevision, capsulesInstalled: !!installArgs.capsulesPacked, groomInstalled: !!installArgs.groomMatrixWorld }, null, 1));
  console.log("frozen install", JSON.stringify({ sha1: snapResult.sha1, densityGuideSha1: snapResult.densityGuideSha1, densityRevision: snapResult.densityRevision }));

  // A29 scalp diagnostics (S1 controls): hide the scalp proxy, or show it alone.
  const hideScalp = process.env.A28_HIDE_SCALP === "1" || process.env.A29_HIDE_SCALP === "1";
  const scalpOnly = process.env.A28_SCALP_ONLY === "1" || process.env.A29_SCALP_ONLY === "1";
  if (hideScalp || scalpOnly) {
    const scalpInfo: any = await page.evaluate(({ hide, only }: { hide: boolean; only: boolean }) => {
      const strand = (window as any).__h.strand; let scalpHidden = 0, ribbonsHidden = 0, scalpSeen = false;
      strand.traverse((o: any) => {
        if (!o.isMesh) return;
        if (o.name === "strand_hair_scalp") { scalpSeen = true; if (hide) { o.visible = false; scalpHidden++; } }
        else if (only && o.material?.uniforms?.uGuideTex) { o.visible = false; ribbonsHidden++; }
      });
      return { scalpSeen, scalpHidden, ribbonsHidden };
    }, { hide: hideScalp, only: scalpOnly });
    console.log("scalp diagnostic", JSON.stringify({ hideScalp, scalpOnly, ...scalpInfo }));
    await writeFile(path.join(out, "scalp-mode.json"), JSON.stringify({ hideScalp, scalpOnly, ...scalpInfo }, null, 1));
  }
  if (MATCHED_RT) {
    // Stop the app loop NOW (before per-view camera work): every HDRI canvas
    // frame is a full env-sample strand render; queued canvas frames would
    // bury the RT draw (measured A27: zero frames behind the GPU queue).
    await page.evaluate(`(()=>{try{window.__h.r.setAnimationLoop(null)}catch(e){}})()`);
    console.log("animation loop stopped for matched RT");
  }

  const shotPNG = async (file: string) => {
    // A29: drain the GPU queue before screenshot. Advanced rear frames take
    // seconds of GPU time (probe5: 16.9s native pre saturation-exit, 7.8s
    // after); a compositor screenshot taken mid-frame captured
    // black/magenta incomplete buffers even though the rendered pixels were
    // correct (verified by synchronous readPixels). Stop the RAF loop once
    // (it otherwise keeps submitting frames that race the screenshot), then
    // a manual render through the same patched pass + a 1px readback stalls
    // until presentation.
    await page.evaluate(`(()=>{const r=window.__h?.r;const scene=window.__openClinXrDebugScene;const cam=window.__openClinXrDebugHoldCamera;if(!r||!scene||!cam)return;try{if(!window.__a29LoopStopped){window.__a29LoopStopped=true;r.setAnimationLoop(null);}r.render(scene,cam);const gl=r.getContext();const px=new Uint8Array(4);gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px);}catch(e){}})()`);
    await page.screenshot({ path: file, timeout: Number(process.env.A28_SCREENSHOT_TIMEOUT_MS || 60000) });
  };

  const recorded: any = frozen ? {} : {};
  for (const view of VIEWS) {
    const d = 0.75, fov = 32;
    if (frozen?.[view]) {
      const f = frozen[view];
      await page.evaluate(`(()=>{const c=window.__openClinXrDebugCamera.clone(false);c.position.set(${f.position[0]},${f.position[1]},${f.position[2]});c.quaternion.set(${f.quaternion[0]},${f.quaternion[1]},${f.quaternion[2]},${f.quaternion[3]});c.fov=${f.fov};c.near=0.02;c.aspect=${VW}/${VH};c.updateProjectionMatrix();c.updateMatrixWorld(true);window.__openClinXrDebugHoldCamera=c})()`);
    } else if (view === "crown") {
      const cam = await page.evaluate(`(()=>{const b=window.__h.bone;b.updateWorldMatrix(true,false);
        const e=b.matrixWorld.elements;const V=b.position.constructor;
        const X=new V(e[0],e[1],e[2]).normalize(),Y=new V(e[4],e[5],e[6]).normalize(),Z=new V(e[8],e[9],e[10]).normalize();
        const centre=new V(e[12],e[13],e[14]).addScaledVector(Y,0.05);
        const off=Y.clone().multiplyScalar(0.86).addScaledVector(Z,-0.5).normalize();
        const c=window.__openClinXrDebugCamera.clone(false);
        c.position.copy(centre).addScaledVector(off,0.75);c.up.copy(Z.clone().multiplyScalar(-1));c.fov=${fov};c.near=0.02;c.aspect=${VW}/${VH};
        c.lookAt(centre);c.updateProjectionMatrix();c.updateMatrixWorld(true);window.__openClinXrDebugHoldCamera=c;
        return{position:c.position.toArray(),quaternion:c.quaternion.toArray(),fov:c.fov,aspect:c.aspect,centre:centre.toArray(),X:X.toArray(),Y:Y.toArray(),Z:Z.toArray(),bone_matrix:e.map(x=>+x.toFixed(6))}})()`);
      recorded[view] = { position: (cam as any).position, quaternion: (cam as any).quaternion, fov: (cam as any).fov, aspect: (cam as any).aspect, yawDeg: 999, centre: (cam as any).centre, X: (cam as any).X, Y: (cam as any).Y, Z: (cam as any).Z, bone_matrix: (cam as any).bone_matrix };
      console.log("recorded crown", view, JSON.stringify({ centre: (cam as any).centre }));
    } else {
      const cam = await page.evaluate(`(()=>{const b=window.__h.bone;b.updateWorldMatrix(true,false);
        const e=b.matrixWorld.elements;const V=b.position.constructor;
        const X=new V(e[0],e[1],e[2]).normalize(),Y=new V(e[4],e[5],e[6]).normalize(),Z=new V(e[8],e[9],e[10]).normalize();
        const centre=new V(e[12],e[13],e[14]).addScaledVector(Y,0.05);
        const yaw=${YAW_DEG[view]}*Math.PI/180;
        const off=Z.clone().multiplyScalar(Math.cos(yaw)).addScaledVector(X,Math.sin(yaw)).normalize();
        const c=window.__openClinXrDebugCamera.clone(false);
        c.position.copy(centre).addScaledVector(off,${d});c.up.copy(Y);c.fov=${fov};c.near=0.02;c.aspect=${VW}/${VH};
        c.lookAt(centre);c.updateProjectionMatrix();c.updateMatrixWorld(true);window.__openClinXrDebugHoldCamera=c;
        return{position:c.position.toArray(),quaternion:c.quaternion.toArray(),fov:c.fov,aspect:c.aspect,
          centre:centre.toArray(),X:X.toArray(),Y:Y.toArray(),Z:Z.toArray(),
          bone_matrix:e.map(x=>+x.toFixed(6))}})()`);
      recorded[view] = { position: (cam as any).position, quaternion: (cam as any).quaternion, fov: (cam as any).fov, aspect: (cam as any).aspect, yawDeg: YAW_DEG[view], centre: (cam as any).centre, X: (cam as any).X, Y: (cam as any).Y, Z: (cam as any).Z, bone_matrix: (cam as any).bone_matrix };
      console.log("recorded", view, JSON.stringify({ centre: (cam as any).centre }));
    }
    await page.waitForTimeout(Number(process.env.A28_SHOT_WAIT_MS || 700));

    // Per-view bench record (landmarks in the app's own groom space via the debug camera).
    const shot = await page.evaluate(`(()=>{const h=window.__h,c=window.__openClinXrDebugHoldCamera,b=h.bone;b.updateWorldMatrix(true,false);
      const lm=${JSON.stringify(LANDMARKS)};const V=c.position.constructor;const out={};
      const strand=h.strand; strand.updateWorldMatrix(true,false);
      for(const [k,p] of Object.entries(lm)){const v=new V(p[0],p[1],p[2]).applyMatrix4(strand.matrixWorld);const w=v.clone();v.project(c);
        out[k]={px:+(((v.x+1)/2)*${VW0}).toFixed(2),py:+(((1-v.y)/2)*${VH0}).toFixed(2),ndc_z:+v.z.toFixed(4),world:w.toArray().map(x=>+x.toFixed(4))}}
      let failed=null; for(let n=strand;n;n=n.parent){ if(n.userData?.strandHairAdvancedFailed){failed=n.userData.strandHairAdvancedFailed;break;} }
      return{cam_pos:c.position.toArray().map(x=>+x.toFixed(5)),cam_quat:c.quaternion.toArray().map(x=>+x.toFixed(6)),fov:c.fov,
        cam_matrixWorld:c.matrixWorld.elements.map(x=>+x.toFixed(8)),cam_projection:c.projectionMatrix.elements.map(x=>+x.toFixed(8)),
        diagnostics:(strand.userData?.strandHairDiagnostics??null),advancedFailed:failed,guidesSha1:${JSON.stringify(frozenSha1)},
        flexAngleDeg:(()=>{const nq=window.__flexNeutralHeadQuat;if(!nq)return null;const Q=h.bone.quaternion.constructor;const cur=h.bone.getWorldQuaternion(new Q());const neu=new Q(nq[0],nq[1],nq[2],nq[3]);return +(cur.angleTo(neu)*180/Math.PI).toFixed(3)})(),
        bone_matrix:b.matrixWorld.elements.map(x=>+(x).toFixed(6)),strand_matrix:strand.matrixWorld.elements.map(x=>+(x).toFixed(6)),lodMeshes:(()=>{const a=[];strand.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uGuideTex)a.push({visible:o.visible,instanceCount:o.geometry.instanceCount})});return a})(),landmarks:out}})()`);
    res.push({ kind: "strand", d, view, ...shot });
    if (flexDeg) {
      const fa = Number((shot as any).flexAngleDeg);
      if (!(fa >= 11 && fa <= 13)) throw new Error(`flex draw-time head angle ${fa}deg (view ${view}) outside 12±1 — refusing neutral-pose capture`);
    }
    console.log(JSON.stringify({ view, cam_pos: shot.cam_pos, diag: shot.diagnostics?.activeShading, failed: shot.advancedFailed, densityRev: shot.diagnostics?.densityRevision, densityGuideRev: shot.diagnostics?.densityGuideRevision }));

    // App-geometry landmarks for the canonical registration check (root/mid/tip
    // of >=32 distributed children incl. hanging posterior strands).
    if (process.env.A28_LANDMARKS !== "0") {
      const lmApp: any = await page.evaluate(`(()=>{
        const strand=window.__h.strand; const cam=window.__openClinXrDebugHoldCamera;
        strand.updateWorldMatrix(true,false);
        let mesh=null; strand.traverse(o=>{if(!mesh&&o.isMesh&&o.material?.uniforms?.uGuideTex)mesh=o});
        if(!mesh) return {error:"no mesh"};
        const u=mesh.material.uniforms; const tex=u.uGuideTex.value; const data=tex.image.data;
        const geo=mesh.geometry; const aGuide=geo.getAttribute("aGuide"), aWeight=geo.getAttribute("aWeight"), aSeed=geo.getAttribute("aSeed"), aLen=geo.getAttribute("aLen");
        const P=u.uPoints.value, SRC=u.uSource.value, CLUMP=u.uClump.value, FRIZZ=u.uFrizz.value, Wd=tex.image.width;
        const capCount=u.uBodyCapsuleCount?.value??0; const capA=(u.uBodyCapsuleA?.value||[]).map(v=>v.toArray()); const capB=(u.uBodyCapsuleB?.value||[]).map(v=>v.toArray());
        const projEnabled=(u.uBodyProjection?.value??1)>=0.5;
        const pcg=(v)=>{ v=(Math.imul(v,747796405)+2891336453)>>>0; const w=Math.imul((((v>>>((v>>>28)+4))^v)>>>0),277803737)>>>0; return ((w>>>22)^w)>>>0; };
        const rand=(seed,k)=>pcg((seed^(Math.imul(k,0x9E3779B9)>>>0))>>>0)/4294967296;
        const guideAt=(g,s)=>{ const x=Math.min(Math.max(s,0),1)*(P-1); const fi=Math.floor(x); const i0=Math.min(fi,P-2); const f=x-fi;
          const a=(g*Wd+i0)*4, b=(g*Wd+i0+1)*4;
          return [data[a]+(data[b]-data[a])*f, data[a+1]+(data[b+1]-data[a+1])*f, data[a+2]+(data[b+2]-data[a+2])*f]; };
        const projectBody=(p)=>{ if(!projEnabled) return p; let out=p.slice();
          for(let pass=0;pass<2;pass++) for(let i=0;i<capCount;i++){ const a=capA[i], b=capB[i], r=a[3];
            const ab=[b[0]-a[0],b[1]-a[1],b[2]-a[2]]; const ab2=ab[0]*ab[0]+ab[1]*ab[1]+ab[2]*ab[2];
            let uu=ab2>1e-12?Math.min(Math.max(((out[0]-a[0])*ab[0]+(out[1]-a[1])*ab[1]+(out[2]-a[2])*ab[2])/ab2,0),1):0;
            const q=[a[0]+ab[0]*uu,a[1]+ab[1]*uu,a[2]+ab[2]*uu];
            let dd=[out[0]-q[0],out[1]-q[1],out[2]-q[2]]; let dl=Math.hypot(dd[0],dd[1],dd[2]);
            if(dl<r){ if(dl<1e-8){ dd=Math.abs(ab[0])<Math.abs(ab[1])?[0,-ab[2],ab[1]]:[-ab[2],0,ab[0]]; dl=Math.max(Math.hypot(dd[0],dd[1],dd[2]),1); }
              out=[q[0]+dd[0]*(r/dl),q[1]+dd[1]*(r/dl),q[2]+dd[2]*(r/dl)]; } }
          return out; };
        const strandPoint=(c,t)=>{ let p;
          if(SRC>0.5){ p=guideAt(aGuide.getComponent(c,0),t); }
          else { const s=t*aLen.getComponent(c,0);
            const gp=[guideAt(aGuide.getComponent(c,0),s),guideAt(aGuide.getComponent(c,1),s),guideAt(aGuide.getComponent(c,2),s)];
            const w0=aWeight.getComponent(c,0), w1=aWeight.getComponent(c,1), w2=1-w0-w1;
            p=[0,1,2].map(ax=>w0*gp[0][ax]+w1*gp[1][ax]+w2*gp[2][ax]);
            const ct=CLUMP*t; p=p.map((v,ax)=>v+(gp[0][ax]-v)*ct);
            if(FRIZZ>0){ const seed=aSeed.getComponent(c,0)>>>0;
              const av=[rand(seed,2),rand(seed,3),rand(seed,4)].map(x=>x*2-1);
              const bv=[rand(seed,5),rand(seed,6),rand(seed,7)].map(x=>x*2-1);
              const freq=2+3*rand(seed,8);
              const sa=Math.sin(6.28318530718*(freq*t+rand(seed,0))), cb=Math.cos(6.28318530718*(freq*t+rand(seed,1)));
              p=p.map((v,ax)=>v+FRIZZ*t*(sa*av[ax]+cb*bv[ax])); } }
          return projectBody(p); };
        const count=aGuide.count; const picks=new Set();
        for(let i=0;i<34;i++) picks.add(Math.floor(i*(count-1)/33));
        let hanging=0;
        for(let c=0;c<count && hanging<14;c+=97){ const rp=strandPoint(c,0);
          const az=Math.abs(Math.atan2(rp[0],rp[2])*180/Math.PI);
          if(az>=99 && rp[1]<-0.027){ picks.add(c); hanging++; } }
        const V=cam.position.constructor;
        const proj=(p)=>{ const v=new V(p[0],p[1],p[2]).applyMatrix4(strand.matrixWorld); const w=v.clone(); v.project(cam);
          return {world:w.toArray().map(x=>+x.toFixed(6)), px1280:[+(((v.x+1)/2)*${VW0}).toFixed(3),+(((1-v.y)/2)*${VH0}).toFixed(3)], px5120:[+(((v.x+1)/2)*5120).toFixed(3),+(((1-v.y)/2)*4000).toFixed(3)], ndc_z:+v.z.toFixed(5)}; };
        const children=[...picks].sort((a,b)=>a-b).map(c=>({child:c,root:proj(strandPoint(c,0)),mid:proj(strandPoint(c,0.5)),tip:proj(strandPoint(c,1))}));
        return {children,segments:u.uSegments.value,bodyProjection:u.uBodyProjection?.value??null,capsuleCount:capCount,
          camera:{matrixWorld:cam.matrixWorld.elements.map(x=>+x.toFixed(8)),projectionMatrix:cam.projectionMatrix.elements.map(x=>+x.toFixed(8))}};
      })()`);
      if ((lmApp as any)?.error) console.log("landmarks-app error", (lmApp as any).error);
      else await writeFile(path.join(out, `landmarks-app-${view}.json`), JSON.stringify({ view, guidesSha1: frozenSha1, ...lmApp }, null, 1));
    }

    // A32 S1: frozen-scene export at the actual strand draw (same frozen
    // guides + frozen camera as the beauty/landmark shots in this loop).
    // Exports camera matrices, an independent effective-light audit
    // (ancestor visibility + camera layers vs the naive traverse collector),
    // groom/density provenance, and evaluated opaque triangles (skinned
    // posed vertices via getVertexPosition + matrixWorld) with per-triangle
    // material records. Strand ribbons and the scalp proxy are categorised
    // and excluded from the opaque payload.
    if (A32_EXPORT) {
      const expDir = path.join(out, `a32-export-${view}`);
      await mkdir(expDir, { recursive: true });
      const payload: any = await page.evaluate(`(()=>{
        const scene=window.__openClinXrDebugScene, cam=window.__openClinXrDebugHoldCamera, strand=window.__h.strand;
        scene.updateMatrixWorld(true);
        const V=cam.position.constructor;
        const tmp=new V();
        const ancVisible=(o)=>{ for(let n=o;n;n=n.parent){ if(!n.visible) return false; } return true; };
        const chainName=(o)=>{ const p=[]; for(let n=o;n;n=n.parent) p.unshift(n.name||n.type); return p.join("/"); };
        const camLayerMask=(cam.layers?cam.layers.mask:null);
        const lightRec=(o)=>{
          const e={type:o.type,name:o.name||"",intensity:o.intensity,visible:o.visible,
            ancestorVisible:ancVisible(o),layersMask:(o.layers?o.layers.mask:null),
            layersTestCamera: camLayerMask===null?null:!!o.layers.test(cam.layers),
            path:chainName(o)};
          try{ e.color=o.color.toArray(); }catch(err){}
          try{ e.hex=o.color.getHexString(); }catch(err){}
          try{ const p=new V(); o.getWorldPosition(p); e.worldPosition=p.toArray(); }catch(err){}
          if(o.target){ try{ const t=new V(); o.target.getWorldPosition(t); e.targetWorldPosition=t.toArray(); }catch(err){} }
          if(o.groundColor){ try{ e.groundColor=o.groundColor.toArray(); }catch(err){} try{ e.groundHex=o.groundColor.getHexString(); }catch(err){} }
          if("distance" in o) e.distance=o.distance;
          if("decay" in o) e.decay=o.decay;
          if("angle" in o) e.angle=o.angle;
          if("penumbra" in o) e.penumbra=o.penumbra;
          if(o.shadow) e.castShadow=!!o.shadow.castShadow;
          return e;
        };
        const naive=[], effective=[];
        scene.traverse(o=>{ if(o.isLight){ const r=lightRec(o); naive.push(r); if(r.visible&&r.ancestorVisible&&r.layersTestCamera!==false) effective.push(r); }});
        let ribbon=null; strand.traverse(o=>{ if(!ribbon&&o.isMesh&&o.material?.uniforms?.uGuideTex) ribbon=o; });
        const u=ribbon?ribbon.material.uniforms:{};
        const capCount=u.uBodyCapsuleCount?.value??0;
        const capA=(u.uBodyCapsuleA?.value||[]).map(v=>v.toArray());
        const capB=(u.uBodyCapsuleB?.value||[]).map(v=>v.toArray());
        const packed=[]; for(let i=0;i<capCount;i++) packed.push(capA[i][0],capA[i][1],capA[i][2],capB[i][0],capB[i][1],capB[i][2],capA[i][3]);
        const lods=[]; strand.traverse(o=>{ if(o.isMesh&&o.material?.uniforms?.uGuideTex) lods.push({visible:o.visible,instanceCount:o.geometry.instanceCount}); });
        const b64=(arr)=>{ const bytes=new Uint8Array(arr.buffer,arr.byteOffset,arr.byteLength); let s=""; for(let i=0;i<bytes.length;i+=32768) s+=String.fromCharCode(...bytes.subarray(i,i+32768)); return s; };
        const matRec=(m)=>{
          if(!m) return {name:null};
          const r={name:m.name||"",type:m.type,transparent:!!m.transparent,opacity:(m.opacity??1),alphaTest:(m.alphaTest??0),side:(m.side??null),depthWrite:(m.depthWrite??null),hasMap:!!m.map};
          try{ if(m.color) r.color=m.color.toArray(); }catch(err){}
          if("roughness" in m) r.roughness=m.roughness;
          if("metalness" in m) r.metalness=m.metalness;
          return r;
        };
        const meshes=[]; const excluded=[];
        scene.traverse(o=>{
          if(!o.isMesh) return;
          const mats=Array.isArray(o.material)?o.material:[o.material];
          const matNames=mats.map(m=>m?m.name||"":"");
          let inStrand=false, isRibbon=false;
          for(let n=o;n;n=n.parent){ if(n.name==="strand_hair"){ inStrand=true; break; } }
          isRibbon=inStrand && !!o.material?.uniforms?.uGuideTex;
          const isScalp=o.name==="strand_hair_scalp";
          const isBrowLash=/eyebrow|eyelash|fitted_hair_toigo/i.test(o.name+" "+matNames.join(" "));
          const onlineVisible=ancVisible(o) && (camLayerMask===null || o.layers.test(cam.layers));
          const meta={name:o.name||"",path:chainName(o),uuid:o.uuid,isSkinnedMesh:!!o.isSkinnedMesh,
            visible:o.visible,ancestorVisible:ancVisible(o),layersMask:(o.layers?o.layers.mask:null),
            layersTestCamera:(camLayerMask===null?null:!!o.layers.test(cam.layers)),
            effectiveVisible:onlineVisible,category:(isRibbon?"strand_ribbon":isScalp?"scalp_proxy":isBrowLash?"brow_lash_card":"opaque"),
            morphInfluences:(o.morphTargetInfluences?o.morphTargetInfluences.length:0),
            morphAttrKeys:(o.geometry?.morphAttributes?Object.keys(o.geometry.morphAttributes):[]),
            matrixWorld:(o.matrixWorld?o.matrixWorld.elements.map(x=>+x.toFixed(8)):null),
            materials:mats.map(matRec), castShadow:!!o.castShadow, receiveShadow:!!o.receiveShadow};
          if(isRibbon||isScalp){ meta.excludedReason=isRibbon?"strand ribbon (hair itself is exported via the canonical)":"scalp proxy shell (not opaque encounter geometry)"; excluded.push(meta); return; }
          if(!onlineVisible){ meta.excludedReason="not effectively visible (ancestor/layer test)"; excluded.push(meta); return; }
          try{ if(o.isSkinnedMesh&&o.skeleton) o.skeleton.update(); }catch(err){}
          const geo=o.geometry; const posAttr=geo.getAttribute("position"); if(!posAttr){ meta.excludedReason="no position attribute"; excluded.push(meta); return; }
          const nv=posAttr.count;
          const posed=new Float32Array(nv*3);
          const tmp2=new V();
          for(let i=0;i<nv;i++){
            if(o.isSkinnedMesh&&o.getVertexPosition){ o.getVertexPosition(i,tmp2); tmp2.applyMatrix4(o.matrixWorld); }
            else { tmp2.fromBufferAttribute(posAttr,i).applyMatrix4(o.matrixWorld); }
            posed[i*3]=tmp2.x; posed[i*3+1]=tmp2.y; posed[i*3+2]=tmp2.z;
          }
          let rest=null;
          if(o.isSkinnedMesh){ rest=new Float32Array(nv*3); for(let i=0;i<nv;i++){ tmp2.fromBufferAttribute(posAttr,i); rest[i*3]=tmp2.x; rest[i*3+1]=tmp2.y; rest[i*3+2]=tmp2.z; } }
          const idxAttr=geo.getIndex();
          const nIdx=idxAttr?idxAttr.count:nv;
          const indices=new Uint32Array(nIdx);
          for(let i=0;i<nIdx;i++) indices[i]=idxAttr?idxAttr.getX(i):i;
          const nTri=Math.floor(nIdx/3);
          const triMat=new Int32Array(nTri).fill(-1);
          const groups=geo.groups||[];
          if(groups.length){
            for(const g of groups){
              for(let e=g.start;e<g.start+g.count;e++){ const t=Math.floor(e/3); if(t<nTri) triMat[t]=g.materialIndex; }
            }
          } else if(mats.length===1){ triMat.fill(0); }
          meta.vertexCount=nv; meta.indexCount=nIdx; meta.triangleCount=nTri;
          meta.hiddenMaterialTriangles=0;
          for(let t=0;t<nTri;t++){ const mi=triMat[t]; const mn=mi>=0?(matNames[mi]||""):""; if(mn.startsWith("openclinxr_hidden_")) meta.hiddenMaterialTriangles++; }
          meshes.push({...meta, posedB64:b64(posed), restB64:rest?b64(rest):null, idxB64:b64(indices), triMatB64:b64(triMat)});
        });
        return {
          camera:{position:cam.position.toArray().map(x=>+x.toFixed(8)),quaternion:cam.quaternion.toArray().map(x=>+x.toFixed(8)),
            matrixWorld:cam.matrixWorld.elements.map(x=>+x.toFixed(8)),projectionMatrix:cam.projectionMatrix.elements.map(x=>+x.toFixed(8)),
            fov:cam.fov,near:cam.near,far:cam.far,aspect:cam.aspect,layersMask:camLayerMask,
            viewport:[${VW0},${VH0}],render5120:[${MW},${MH}]},
          lights:{naive,effective},
          groom:{strandName:strand.name||"strand_hair",strandMatrixWorld:Array.from(strand.matrixWorld.elements),
            capsulesPacked:packed,capsuleCount:capCount,bodyProjection:(u.uBodyProjection?.value??null),
            lods,diagnostics:(strand.userData?.strandHairDiagnostics??null),segments:(u.uSegments?.value??null)},
          meshes, excluded,
          renderer:{toneMapping:null,note:"filled node-side from __h.r if present"},
        };
      })()`);
      if ((payload as any)?.error) throw new Error(`a32 export: ${(payload as any).error}`);
      const p: any = payload;
      const meshFiles: any[] = [];
      for (let i = 0; i < p.meshes.length; i++) {
        const m = p.meshes[i];
        const stem = `mesh-${String(i).padStart(3, "0")}`;
        await writeFile(path.join(expDir, `${stem}.posed.bin`), Buffer.from(m.posedB64, "latin1"));
        await writeFile(path.join(expDir, `${stem}.idx.bin`), Buffer.from(m.idxB64, "latin1"));
        await writeFile(path.join(expDir, `${stem}.trimat.bin`), Buffer.from(m.triMatB64, "latin1"));
        if (m.restB64) await writeFile(path.join(expDir, `${stem}.rest.bin`), Buffer.from(m.restB64, "latin1"));
        const { posedB64, idxB64, triMatB64, restB64, ...meta } = m;
        meshFiles.push({ ...meta, fileStem: stem, posedBytes: Buffer.from(m.posedB64, "latin1").byteLength, idxBytes: Buffer.from(m.idxB64, "latin1").byteLength, triMatBytes: Buffer.from(m.triMatB64, "latin1").byteLength, restBytes: m.restB64 ? Buffer.from(m.restB64, "latin1").byteLength : 0 });
      }
      const expManifest = {
        view, guidesSha1: frozenSha1, coordinateConvention: "three.js world metres, Y-up, right-handed; evaluated (skinned posed) positions",
        camera: p.camera, lights: p.lights, groom: p.groom, meshes: meshFiles, excluded: p.excluded,
        rendererNote: p.renderer?.note ?? null,
      };
      await writeFile(path.join(expDir, "export-manifest.json"), JSON.stringify(expManifest, null, 1));
      console.log("a32 export", view, "meshes", meshFiles.length, "excluded", p.excluded.length, "lights effective", p.lights.effective.length, "/", p.lights.naive.length);
    }

    if (MATCHED_RT) {
      // Explicit linear render-target capture of the real app mesh (hair-only).
      const setup: any = await page.evaluate(`(async()=>{
        const r=window.__h.r, scene=window.__openClinXrDebugScene, strand=window.__h.strand;
        if(!window.__a28Three){
          let lastErr="";
          // Import the EXACT three module instance the app loaded (same URL =>
          // same module graph entry): a foreign instance's WebGLRenderTarget
          // is not accepted by this renderer (measured A27: zero frames).
          const resUrls=performance.getEntriesByType("resource").map(e=>e.name).filter(n=>n.includes("three")&&n.includes(".js"));
          const urls=[...resUrls,"/node_modules/.vite/deps/three.js","/node_modules/three/build/three.module.js"];
          for(const u of urls){
            try{ const mod=await import(u); if(mod.WebGLRenderTarget){ window.__a28Three=mod; break; } lastErr="no WebGLRenderTarget export from "+u; }catch(e){ lastErr=String(e&&e.message||e); } }
          if(!window.__a28Three) return {error:"no three module for WebGLRenderTarget: "+lastErr+" tried "+urls.join(",")};
        }
        const THREE=window.__a28Three;
        const DEPTH_MASK=${A32_DEPTH_MASK};
        const DEPTH_DEMO=${A33_DEPTH_DEMO};
        // A33 S0 corrected depth mask: white unlit fibres (uDebugModeAdv=11)
        // with FAITHFUL opaque depth behaviour. Per material SLOT (groups,
        // draw ranges, geometry, morphs, skinning, ancestor visibility and
        // camera layers untouched): hidden slots stay hidden; transparent
        // non-depth-writing slots are hidden (they write no depth in beauty
        // and must not occlude); depth-writing slots become black depth-
        // writing basic material preserving side/alphaTest/map. The scalp
        // proxy (transparent, depthWrite=false) is hidden, never a blocker.
        // The A32 path replaced each mesh's whole material array with one
        // black material, exposing hidden slots and occluding with scalp.
        // Pre-A32 hair-only path (DEPTH_MASK=false) hides every non-ribbon.
        let hidden=0, blackSwapped=0, browHidden=0, scalpHidden=0, blackSwappedSlots=0, hiddenSlotsPreserved=0, nonDepthSlotsHidden=0;
        let depthDemo=null;
        if(DEPTH_MASK && DEPTH_DEMO){
          const cam=window.__openClinXrDebugHoldCamera;
          // Head-bone world position (strand template geometry bbox is NOT a
          // world bbox — instanced ribbon templates span segment counts).
          const centre=new THREE.Vector3(); window.__h.bone.getWorldPosition(centre); centre.y+=0.09;
          const toCam=new THREE.Vector3().copy(cam.position).sub(centre).normalize();
          const ce=cam.matrixWorld.elements;
          const right=new THREE.Vector3(ce[0],ce[1],ce[2]).normalize();
          const up=new THREE.Vector3(ce[4],ce[5],ce[6]).normalize();
          const anchor=centre.clone().addScaledVector(toCam,0.38);
          const mkPlane=(name,mat,offRight,offUp)=>{
            const m=new THREE.Mesh(new THREE.PlaneGeometry(0.032,0.032),mat); m.name=name;
            m.position.copy(anchor).addScaledVector(right,offRight).addScaledVector(up,offUp);
            m.lookAt(m.position.clone().add(toCam)); scene.add(m); return m; };
          const transMat=new THREE.MeshBasicMaterial({color:0xff0000,transparent:true,opacity:0.5,depthWrite:false}); transMat.name="a33_demo_transparent_nodepth";
          const opaqueMat=new THREE.MeshBasicMaterial({color:0x204060}); opaqueMat.name="a33_demo_opaque";
          const demoT=mkPlane("a33_demo_transparent",transMat,-0.032,0.01);
          const demoO=mkPlane("a33_demo_opaque",opaqueMat,0,0.01);
          // two-quad mesh: left quad hidden slot, right quad visible slot
          const geo=new THREE.BufferGeometry();
          const hw=0.011, hh=0.016;
          const verts=new Float32Array([-hw,-hh,0, hw,-hh,0, hw,hh,0, -hw,hh,0, 0,-hh,0, 2*hw,-hh,0, 2*hw,hh,0, 0,hh,0]);
          geo.setAttribute("position",new THREE.BufferAttribute(verts,3));
          geo.setIndex([0,1,2,0,2,3,4,5,6,4,6,7]);
          geo.addGroup(0,6,0); geo.addGroup(6,6,1);
          const hiddenMat=new THREE.MeshBasicMaterial({color:0x00ff00}); hiddenMat.name="openclinxr_hidden_a33_demo"; hiddenMat.visible=false;
          const visMat=new THREE.MeshBasicMaterial({color:0x406020}); visMat.name="a33_demo_visible_slot";
          const demoH=new THREE.Mesh(geo,[hiddenMat,visMat]); demoH.name="a33_demo_hidden_visible";
          demoH.position.copy(anchor).addScaledVector(right,0.028).addScaledVector(up,0.01);
          demoH.lookAt(demoH.position.clone().add(toCam)); scene.add(demoH);
          scene.updateMatrixWorld(true);
          const projBox=(mesh)=>{
            mesh.geometry.computeBoundingBox(); const bb=mesh.geometry.boundingBox; const pts=[];
            for(const cx of [bb.min.x,bb.max.x]) for(const cy of [bb.min.y,bb.max.y]){ const v=new THREE.Vector3(cx,cy,0).applyMatrix4(mesh.matrixWorld); v.project(cam); pts.push([((v.x+1)/2)*1280,((1-v.y)/2)*1000]); }
            const xs=pts.map(p=>p[0]), ys=pts.map(p=>p[1]);
            return {x0:Math.min(...xs),x1:Math.max(...xs),y0:Math.min(...ys),y1:Math.max(...ys)}; };
          depthDemo={transparent:projBox(demoT),opaque:projBox(demoO),hiddenSlotMesh:projBox(demoH),
            note:"1280x1000 top-origin px boxes; scale x4 for the 5120 matched frame. Expectations: transparent-nondepth and hidden-slot areas retain white hair, opaque and visible-slot areas are black."};
        }
        scene.traverse(o=>{ if(o.isMesh){ let inStrand=false; for(let n=o;n;n=n.parent){ if(n.name==="strand_hair"){inStrand=true;break;} }
          const isRibbon=inStrand && o.material?.uniforms?.uGuideTex;
          const isScalp=o.name==="strand_hair_scalp";
          if(DEPTH_MASK){
            if(isRibbon) return;
            const matsIn=Array.isArray(o.material)?o.material:[o.material];
            const isBrow=/eyebrow|eyelash|fitted_hair_toigo/i.test(o.name+" "+matsIn.map(m=>m?m.name||"":"").join(" "));
            if(isBrow){ if(o.visible){o.visible=false; browHidden++;} return; }
            if(isScalp){ if(o.visible){o.visible=false; scalpHidden++;} return; }
            const mats=matsIn.map(m=>{
              if(!m) return m;
              if(m.visible===false){ hiddenSlotsPreserved++; return m; }
              if(m.transparent===true && m.depthWrite===false){ nonDepthSlotsHidden++; const nm=m.clone(); nm.visible=false; return nm; }
              blackSwappedSlots++;
              const bm=new THREE.MeshBasicMaterial({color:0x000000,side:(m.side??THREE.FrontSide),alphaTest:(m.alphaTest??0),map:(m.map??null),transparent:false,depthWrite:true});
              bm.name="a33_depth_blocker_black"; bm.toneMapped=false; return bm;
            });
            o.material=Array.isArray(o.material)?mats:mats[0]; blackSwapped++;
            return;
          }
          if(!isRibbon || isScalp){ if(o.visible){o.visible=false; hidden++;} } }});
        scene.background=DEPTH_MASK?new THREE.Color(0x000000):null;
        if(DEPTH_MASK){ strand.traverse(o=>{ if(o.isMesh&&o.material?.uniforms?.uGuideTex){ o.material.uniforms.uDebugModeAdv.value=11; }}); }
        // Stop the app RAF loop: in HDRI mode every canvas frame is a full
        // 1024+128-sample strand render; leaving the loop running buries the
        // RT draw under minutes of queued canvas frames (measured A27).
        try{ r.setAnimationLoop(null); }catch(e){}
        strand.traverse(o=>{ if(o.isMesh&&o.material?.uniforms?.uGuideTex){ o.material.toneMapped=false; o.material.alphaToCoverage=false; o.material.needsUpdate=true; }});
        r.toneMapping=0;
        if(!window.__a28RT){
          const rt=new THREE.WebGLRenderTarget(${MW},${MH},{type:THREE.HalfFloatType});
          rt.texture.minFilter=THREE.NearestFilter; rt.texture.magFilter=THREE.NearestFilter;
          window.__a28RT=rt;
        }
        return {rt:[window.__a28RT.width,window.__a28RT.height],hidden,blackSwapped,blackSwappedSlots,hiddenSlotsPreserved,nonDepthSlotsHidden,scalpHidden,browHidden,depthMask:DEPTH_MASK,depthMaskMethod:DEPTH_MASK?"a33-faithful-per-slot: hidden slots preserved, transparent non-depth-writing slots hidden, depth-writing slots blackened preserving side/alphaTest/map; groups/drawRange/morph/skinning/ancestor-visibility/layers untouched":null,depthDemo};
      })()`);
      console.log("matched RT setup", JSON.stringify(setup));
      if (setup?.error) throw new Error(`matched RT setup: ${setup.error}`);
      await page.waitForTimeout(400);
      const renderRes: any = await page.evaluate(`(()=>{
        const r=window.__h.r, scene=window.__openClinXrDebugScene, cam=window.__openClinXrDebugHoldCamera, rt=window.__a28RT;
        const strand=window.__h.strand; const ribbons=[];
        strand.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uGuideTex)ribbons.push({visible:o.visible,inst:o.geometry.instanceCount,toneMapped:o.material.toneMapped})});
        r.setRenderTarget(rt); r.render(scene,cam);
        const info1={...r.info.render};
        r.render(scene,cam);
        const info2={...r.info.render};
        let rtMax=-1, rtAlphaCount=0, uniforms={};
        try{
          let mesh=null; strand.traverse(o=>{if(!mesh&&o.isMesh&&o.material?.uniforms?.uGuideTex)mesh=o});
          if(mesh){ const u=mesh.material.uniforms; uniforms={uPhysicalWidthOnly:u.uPhysicalWidthOnly?.value,uEnvModeAdv:u.uEnvModeAdv?.value,uEnvCount:u.uEnvCount?.value,uLobeCount:u.uLobeCount?.value,uDrawSize:u.uDrawSize?.value?.toArray(),uDebugModeAdv:u.uDebugModeAdv?.value,uSelfShadowOn:u.uSelfShadowOn?.value}; }
          if(rt.width<=1280){ const buf=new Uint16Array(rt.width*rt.height*4); r.readRenderTargetPixels(rt,0,0,rt.width,rt.height,buf);
            for(let i=0;i<buf.length;i+=4){ const a=buf[i+3]; if(a>0)rtAlphaCount++; const v=Math.max(buf[i],buf[i+1],buf[i+2]); if(v>rtMax)rtMax=v; } }
        }catch(e){ uniforms={error:String(e&&e.message||e)}; }
        return {camMatrix:cam.matrixWorld.elements.map(x=>+x.toFixed(8)),proj:cam.projectionMatrix.elements.map(x=>+x.toFixed(8)),ribbons,info1,info2,currentRT:!!r.getRenderTarget(),rtMax,rtAlphaCount,uniforms};
      })()`);
      const TILE_ROWS = 250;
      const hiPath = path.join(out, `matched-${view}-5120.halfbin`);
      const chunks: Buffer[] = [];
      for (let y0 = 0; y0 < MH; y0 += TILE_ROWS) {
        const th = Math.min(TILE_ROWS, MH - y0);
        const tile: any = await page.evaluate((a: { y0: number; th: number; w: number }) => {
          const r = (window as any).__h.r, rt = (window as any).__a28RT;
          const buf = new Uint16Array(a.w * a.th * 4);
          r.readRenderTargetPixels(rt, 0, a.y0, a.w, a.th, buf);
          const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
          let bin = "";
          for (let i = 0; i < u8.length; i += 16384) bin += String.fromCharCode(...u8.subarray(i, i + 16384));
          return { b64: bin };
        }, { y0, th, w: MW });
        chunks.push(Buffer.from(String(tile.b64), "latin1"));
        console.log("matched tile", y0, th, "b64len", String(tile.b64).length, "bytes", chunks[chunks.length - 1]?.byteLength);
      }
      const hi = Buffer.concat(chunks);
      const expectBytes = MW * MH * 4 * 2;
      if (hi.byteLength !== expectBytes) throw new Error(`matched RT byte mismatch ${hi.byteLength} != ${expectBytes}`);
      await writeFile(hiPath, hi);
      await writeFile(hiPath + ".json", JSON.stringify({ width: MW, height: MH, format: A32_DEPTH_MASK ? "RGBA half-float bits, BOTTOM-origin rows, scene-linear (NoToneMapping, RT), A33 corrected native depth mask: white debug fibres (uDebugModeAdv=11) with faithful per-slot opaque depth blockers (see depthSetup.depthMaskMethod), brow/lash/cardhair hidden, transparent non-depth-writing scalp excluded" : "RGBA half-float bits, BOTTOM-origin rows, scene-linear (NoToneMapping, RT), hair-only on black", depthMask: A32_DEPTH_MASK, depthSetup: setup, sha256: createHash("sha256").update(hi).digest("hex"), guidesSha1: frozenSha1, view, ...renderRes }, null, 1));
      console.log("matched RT", view, hi.byteLength, createHash("sha256").update(hi).digest("hex").slice(0, 16));
      res.push({ kind: "matched-rt", view, file: path.basename(hiPath), bytes: hi.byteLength });
    } else {
      await shotPNG(path.join(out, `d${d}-${view}-strand.png`));
      if (SHADING === "advanced" && CONTROLS !== "none") {
        const ctlList = CONTROLS === "a33transport"
          ? ["transportgeo", "transportsec"]
          : CONTROLS === "a30"
          ? ["directonly", "direct-noskull", "direct-nobody", "direct-selfonly", "noskull", "incidentpoint", "incidentdir", "incidentself", "reflectiononly", "transmissiononly", "ambientonly", "mask"]
          : CONTROLS === "full"
          ? ["noshadow", "notrans", "noskull", "visoff", "directonly", "ambientonly", "reflectiononly", "transmissiononly", "odmap", "skullmap", "ambvis", "bodyvis", "skullbody", "mask"]
          : ["noshadow", "notrans"];
        const ctlCode: Record<string, string> = {
          noshadow: `o.material.uniforms["uSelfShadowOn"].value=0`,
          notrans: `o.material.uniforms["uTransmissionOn"].value=0`,
          noskull: `o.material.uniforms["uSkullOn"].value=0;o.material.uniforms["uBodyVisOn"].value=0`,
          visoff: `o.material.uniforms["uSelfShadowOn"].value=0;o.material.uniforms["uSkullOn"].value=0;o.material.uniforms["uBodyVisOn"].value=0`,
          "direct-noskull": `o.material.uniforms["uDebugModeAdv"].value=1;o.material.uniforms["uSkullOn"].value=0`,
          "direct-nobody": `o.material.uniforms["uDebugModeAdv"].value=1;o.material.uniforms["uBodyVisOn"].value=0`,
          "direct-selfonly": `o.material.uniforms["uDebugModeAdv"].value=1;o.material.uniforms["uSkullOn"].value=0;o.material.uniforms["uBodyVisOn"].value=0`,
          incidentpoint: `(()=>{const sc=window.__openClinXrDebugScene;let best=null;sc.traverse(x=>{if(x.isPointLight&&(!best||x.intensity>best.intensity))best=x});if(!best)throw new Error("no point light");const p=best.position.clone();best.getWorldPosition(p);o.material.uniforms["uDebugModeAdv"].value=12;o.material.uniforms["uDebugLightPosW"].value.copy(p);})()`,
          incidentdir: `(()=>{const sc=window.__openClinXrDebugScene;let best=null;sc.traverse(x=>{if(x.isDirectionalLight&&(!best||x.intensity>best.intensity))best=x});if(!best)throw new Error("no directional light");const p=best.position.clone();best.getWorldPosition(p);const t=best.target.position.clone();best.target.getWorldPosition(t);const d=p.clone().sub(t).normalize();o.material.uniforms["uDebugModeAdv"].value=12;o.material.uniforms["uDebugLightPosW"].value.copy(t.add(d.multiplyScalar(10)));})()`,
          incidentself: `(()=>{const sc=window.__openClinXrDebugScene;let best=null;sc.traverse(x=>{if(x.isPointLight&&(!best||x.intensity>best.intensity))best=x});const p=best.position.clone();best.getWorldPosition(p);o.material.uniforms["uDebugModeAdv"].value=13;o.material.uniforms["uDebugLightPosW"].value.copy(p);})()`,
          directonly: `o.material.uniforms["uDebugModeAdv"].value=1`,
          ambientonly: `o.material.uniforms["uDebugModeAdv"].value=2`,
          reflectiononly: `o.material.uniforms["uDebugModeAdv"].value=3`,
          transmissiononly: `o.material.uniforms["uDebugModeAdv"].value=4`,
          odmap: `o.material.uniforms["uDebugModeAdv"].value=5`,
          skullmap: `o.material.uniforms["uDebugModeAdv"].value=6`,
          ambvis: `o.material.uniforms["uDebugModeAdv"].value=7`,
          bodyvis: `o.material.uniforms["uDebugModeAdv"].value=8`,
          skullbody: `o.material.uniforms["uDebugModeAdv"].value=9`,
          mask: `o.material.uniforms["uDebugModeAdv"].value=11`,
          // A33 S3 isolation: transport mode 1 = geometric direct only,
          // 2 = secondary only (uTransportMode uniform, shared evidence).
          transportgeo: `if(o.material.uniforms["uTransportMode"])o.material.uniforms["uTransportMode"].value=1`,
          transportsec: `if(o.material.uniforms["uTransportMode"])o.material.uniforms["uTransportMode"].value=2`,
        };
        const restoreCode: Record<string, string> = {
          noshadow: `o.material.uniforms["uSelfShadowOn"].value=1`,
          notrans: `o.material.uniforms["uTransmissionOn"].value=1`,
          noskull: `o.material.uniforms["uSkullOn"].value=1;o.material.uniforms["uBodyVisOn"].value=1`,
          visoff: `o.material.uniforms["uSelfShadowOn"].value=1;o.material.uniforms["uSkullOn"].value=1;o.material.uniforms["uBodyVisOn"].value=1`,
          "direct-noskull": `o.material.uniforms["uDebugModeAdv"].value=0;o.material.uniforms["uSkullOn"].value=1`,
          "direct-nobody": `o.material.uniforms["uDebugModeAdv"].value=0;o.material.uniforms["uBodyVisOn"].value=1`,
          "direct-selfonly": `o.material.uniforms["uDebugModeAdv"].value=0;o.material.uniforms["uSkullOn"].value=1;o.material.uniforms["uBodyVisOn"].value=1`,
          incidentpoint: `o.material.uniforms["uDebugModeAdv"].value=0`,
          incidentdir: `o.material.uniforms["uDebugModeAdv"].value=0`,
          incidentself: `o.material.uniforms["uDebugModeAdv"].value=0`,
          directonly: `o.material.uniforms["uDebugModeAdv"].value=0`,
          ambientonly: `o.material.uniforms["uDebugModeAdv"].value=0`,
          reflectiononly: `o.material.uniforms["uDebugModeAdv"].value=0`,
          transmissiononly: `o.material.uniforms["uDebugModeAdv"].value=0`,
          odmap: `o.material.uniforms["uDebugModeAdv"].value=0`,
          skullmap: `o.material.uniforms["uDebugModeAdv"].value=0`,
          ambvis: `o.material.uniforms["uDebugModeAdv"].value=0`,
          bodyvis: `o.material.uniforms["uDebugModeAdv"].value=0`,
          skullbody: `o.material.uniforms["uDebugModeAdv"].value=0`,
          mask: `o.material.uniforms["uDebugModeAdv"].value=0`,
          transportgeo: `if(o.material.uniforms["uTransportMode"])o.material.uniforms["uTransportMode"].value=3`,
          transportsec: `if(o.material.uniforms["uTransportMode"])o.material.uniforms["uTransportMode"].value=3`,
        };
        for (const ctl of ctlList) {
          await page.evaluate(`(()=>{const st=window.__h.strand;st.traverse(o=>{if(o.isMesh&&o.material&&o.material.uniforms){${ctlCode[ctl]}}});})()`);
          await page.waitForTimeout(450);
          await shotPNG(path.join(out, `d${d}-${view}-strand-${ctl}.png`));
          res.push({ kind: "strand-control", control: ctl, view } as any);
          await page.evaluate(`(()=>{const st=window.__h.strand;st.traverse(o=>{if(o.isMesh&&o.material&&o.material.uniforms){${restoreCode[ctl]}}});})()`);
          await page.waitForTimeout(250);
        }
      }
    }
  }

  // A28 S4 / A29 fix: consecutive resolved frames during a small camera
  // movement. Each offset is applied ABSOLUTELY from the cloned original
  // transform (A28 accumulated position.x += off, so frames 0/2 collided);
  // orientation stays fixed and every position is recorded.
  const motionFrames = Number(process.env.A28_MOTION_FRAMES || 0);
  if (motionFrames > 0 && !MATCHED_RT) {
    const motionRecords: any[] = [];
    for (let i = 0; i < motionFrames; i++) {
      const off = (i - (motionFrames - 1) / 2) * 0.006;
      const rec: any = await page.evaluate(({ off }: { off: number }) => {
        const c = window.__openClinXrDebugHoldCamera;
        if (!window.__a29CamOrig) {
          const right = new (c.position.constructor)(1, 0, 0).applyQuaternion(c.quaternion);
          window.__a29CamOrig = { pos: c.position.toArray(), quat: c.quaternion.toArray(), right: right.toArray() };
        }
        const o = window.__a29CamOrig;
        c.position.set(o.pos[0] + o.right[0] * off, o.pos[1] + o.right[1] * off, o.pos[2] + o.right[2] * off);
        c.quaternion.set(o.quat[0], o.quat[1], o.quat[2], o.quat[3]);
        c.updateMatrixWorld(true);
        window.__openClinXrDebugHoldCamera = c;
        return { position: c.position.toArray(), quaternion: c.quaternion.toArray(), origPosition: o.pos, right: o.right };
      }, { off });
      motionRecords.push({ frame: i, offsetM: off, ...rec });
      await page.waitForTimeout(350);
      await shotPNG(path.join(out, `motion-${String(i).padStart(2, "0")}.png`));
      res.push({ kind: "motion", frame: i, camOffsetM: off, camOffsetX: off, camPosition: rec.position, camQuaternion: rec.quaternion } as any);
    }
    const positions = motionRecords.map((r: any) => r.position.join(","));
    if (new Set(positions).size !== positions.length) throw new Error(`motion: duplicate camera positions ${JSON.stringify(positions)} — refusing`);
    await writeFile(path.join(out, "motion.json"), JSON.stringify({ frames: motionRecords, distinctPositions: new Set(positions).size }, null, 1));
    await page.evaluate(`(()=>{const c=window.__openClinXrDebugHoldCamera;const o=window.__a29CamOrig;if(o){c.position.set(o.pos[0],o.pos[1],o.pos[2]);c.quaternion.set(o.quat[0],o.quat[1],o.quat[2],o.quat[3]);c.updateMatrixWorld(true);}})()`);
  }
  await writeFile(path.join(out, "bench.json"), JSON.stringify(res, null, 1));
  if (!frozen && camPath) await writeFile(camPath, JSON.stringify(recorded, null, 1));
  await page.close();
} finally { await browser.close(); await stopPortlessDevServer(server.proc); }
