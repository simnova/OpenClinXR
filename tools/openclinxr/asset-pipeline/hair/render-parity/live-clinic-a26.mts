// A26 clinic capture: A18 frozen protocol + hairShading opt-in (A26_SHADING), diagnostics, crown view, in-session controls.
// Camera transforms are established ONCE from the actual head-bone frame
// (front = bone +Z, profiles = bone +/-X, rear = bone -Z, three-quarter/
// rear34 at 45/135 deg, image up = bone +Y, distance 0.75 m, fov 32) and
// recorded to CLINIC_CAMJSON (first/MAIN neutral run); later runs (HEAD,
// flexion) replay the recorded transforms verbatim. Landmarks are the
// actor's own groom-space points (LANDMARKS_JSON, derive_cameras.py).
// Views selectable via A18_VIEWS="front,profile_p,..." (default all six).
// Usage: CLINIC_CAMJSON=$E/clinic-camera-<slug>.json LANDMARKS_JSON=$E/landmarks-<slug>.json pnpm exec tsx live-frozen-generic.mts <out> <scenario> <stem>
import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync as readSync, existsSync as exists } from "node:fs";
import path from "node:path";
import { recordClinicInfo } from "./clinic-info-a26.mts";
const W = process.cwd();
const { chromium } = await import(path.join(W, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));
const { spawnPortlessDevServer, stopPortlessDevServer } = await import(path.join(W, "tools/openclinxr/evidence/lib/portless-server.ts"));
const [out = "", sc = "", stem = ""] = process.argv.slice(2);
const camPath = process.env.CLINIC_CAMJSON || process.env.PEDS_CLINIC_CAMJSON || "";
const lmPath = process.env.LANDMARKS_JSON || process.env.PEDS_LANDMARKS_JSON || "";
let frozen: any = null;
if (camPath && exists(camPath)) { try { frozen = JSON.parse(readSync(camPath, "utf8")); } catch {} }
const LANDMARKS: Record<string, [number, number, number]> = JSON.parse(readSync(lmPath, "utf8"));
const VIEWS = ((process.env.A18_VIEWS || "front,front34,profile_p,profile_m,rear34,rear").split(",").map((s: string) => s.trim()).filter(Boolean)) as unknown as readonly string[];
const YAW_DEG: Record<string, number> = { front: 0, front34: 45, profile_p: 90, profile_m: -90, rear34: 135, rear: 180 };
await mkdir(out, { recursive: true });
const server = await spawnPortlessDevServer({ filter: "@openclinxr/ui-xr", cwd: W, readyTimeoutMs: 180_000 });
const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const res: any[] = [];
try {
  const VW = Number(process.env.A26_VIEWPORT_W || 1280), VH = Number(process.env.A26_VIEWPORT_H || 1000);
  const SHADING = process.env.A26_SHADING || "legacy";
  const EXTRA_QS = process.env.A26_EXTRA_QS || "";
  const page = await browser.newPage({ viewport: { width: VW, height: VH }, deviceScaleFactor: Number(process.env.A26_DSF || 1) });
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
    const flexDeg = Number(process.env.A13_FLEX_DEG || process.env.A12_FLEX_DEG || 0);
  if (flexDeg) {
    // A13 S3: coherent articulated pose imposed BEFORE the hair update.
    // Pitch (about the head bone's world lateral X axis) is distributed
    // across the neck*/head chain as local-quaternion increments; bone-local
    // translations and scales are preserved verbatim from the pinned pose.
    // The wrapper installed here is the outermost scene.onBeforeRender, so it
    // runs before the strand drive (hair.update); it reapplies the flex
    // locals (the mixer rewrites them each frame), refreshes the entire
    // actor hierarchy and every skeleton, then delegates to the hair update.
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
      const applyFlex=()=>{
        for(const ent of base){ ent.bone.position.set(ent.pos[0],ent.pos[1],ent.pos[2]); ent.bone.scale.set(ent.scl[0],ent.scl[1],ent.scl[2]); ent.bone.quaternion.set(ent.quat[0],ent.quat[1],ent.quat[2],ent.quat[3]); }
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
      applyFlex();
      window.__flexChain=chain.map(b=>({bone:b,name:b.name,pos:b.position.toArray(),quat:b.quaternion.toArray(),scale:b.scale.toArray()}));
      window.__flexActor=actor; window.__flexDeg=${flexDeg};
      const scene=window.__openClinXrDebugScene; const prev=scene.onBeforeRender;
      scene.onBeforeRender=function(r,s,c,...rest){
        const fl=globalThis.__flexChain;
        if(fl){ for(const en of fl){ en.bone.position.set(en.pos[0],en.pos[1],en.pos[2]); en.bone.scale.set(en.scale[0],en.scale[1],en.scale[2]); en.bone.quaternion.set(en.quat[0],en.quat[1],en.quat[2],en.quat[3]); }
          const a=globalThis.__flexActor; if(a){ a.updateMatrixWorld(true); a.traverse(o=>{ if(o.isSkinnedMesh){ try{o.skeleton.update();}catch(err){} } }); } }
        return prev&&prev.call(this,r,s,c,...rest); };
      applyFlex();
      return {flexDeg:${flexDeg},chain:chain.map(b=>b.name),perBoneDeg:${flexDeg}/chain.length,lateral:lateral.toArray(),
        locals:window.__flexChain.map(en=>({name:en.name,pos:en.pos,quat:en.quat,scale:en.scale}))}; })()`);
    console.log("flex", JSON.stringify(flexInfo));
    if (flexInfo?.error) throw new Error(`flex: ${flexInfo.error}`);
    for (let i = 0; i < 6; i++) { await page.evaluate(`window.__virtStep(1000/60)`); await page.waitForTimeout(90); }
  }
const shotPNG = async (file: string) => {
  if (process.env.A26_READPIXELS === "1") {
    const shot: any = await page.evaluate(`(()=>{const r=window.__h.r,scene=window.__openClinXrDebugScene,cam=window.__openClinXrDebugHoldCamera;const w=r.domElement.width,h=r.domElement.height;const RT=r.constructor;let rt=null;scene.traverse(o=>{});const THREE_RT=window.__a26RT||null;const mkRT=()=>{const m=cam;return null;};const gl=r.getContext();const texType=5121;const fmt=1028;const tgt={};const WebGLRT=(window.__openClinXrRT);const rtNew=WebGLRT?new WebGLRT(w,h):null;if(!rtNew)return{error:"no RT ctor"};rtNew.texture.colorSpace="srgb";const prevTM=r.toneMapping;r.toneMapping=6;r.setRenderTarget(rtNew);r.render(scene,cam);r.render(scene,cam);const buf=new Uint8Array(w*h*4);r.readRenderTargetPixels(rtNew,0,0,w,h,buf);r.setRenderTarget(null);r.toneMapping=prevTM;rtNew.dispose();let bin="";for(let i=0;i<buf.length;i+=32766){bin+=String.fromCharCode(...buf.subarray(i,i+32766));}return{w,h,toneMapping:6,prevToneMapping:prevTM,b64:btoa(bin)};})()`);
    if (shot.error) throw new Error("RT capture: " + shot.error);
    await writeFile(file.replace(/\.png$/, ".rgba"), Buffer.from(String(shot.b64), "base64"));
    await writeFile(file + ".json", JSON.stringify({ w: shot.w, h: shot.h, toneMapping: shot.toneMapping, format: "RGBA8 bottom-origin rows via RT readback, AgX display RT" }, null, 1));
  } else {
    await page.screenshot({ path: file, timeout: Number(process.env.A26_SCREENSHOT_TIMEOUT_MS || 30000) });
  }
};})()`);
    await writeFile(file.replace(/\.png$/, ".rgba"), Buffer.from(String(shot.b64), "base64"));
    await writeFile(file + ".json", JSON.stringify({ w: shot.w, h: shot.h, toneMapping: shot.toneMapping, outputColorSpace: shot.outputColorSpace, format: "RGBA8 bottom-origin rows via readPixels after synchronous render" }, null, 1));
  } else {
    await page.screenshot({ path: file, timeout: Number(process.env.A26_SCREENSHOT_TIMEOUT_MS || 30000) });
  }
};
await recordClinicInfo(page, out);
  const recorded: any = frozen ? {} : {};
  for (const view of VIEWS) {
    const d = 0.75, fov = 32;
    if (frozen?.[view]) {
      const f = frozen[view];
      await page.evaluate(`(()=>{const c=window.__openClinXrDebugCamera.clone(false);c.position.set(${f.position[0]},${f.position[1]},${f.position[2]});c.quaternion.set(${f.quaternion[0]},${f.quaternion[1]},${f.quaternion[2]},${f.quaternion[3]});c.fov=${f.fov};c.near=0.02;c.aspect=${f.aspect};c.updateProjectionMatrix();c.updateMatrixWorld(true);window.__openClinXrDebugHoldCamera=c})()`);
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
      // Establish from the actual head-bone frame: +Z front (face), +/-X profiles, +Y up (crown).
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
      console.log("recorded", view, JSON.stringify({ centre: (cam as any).centre, X: (cam as any).X, Y: (cam as any).Y, Z: (cam as any).Z }));
    }
    await page.waitForTimeout(Number(process.env.A26_SHOT_WAIT_MS || 700));
    for (let i = 0; i < 2; i++) { await page.evaluate(`window.__virtStep(1000/60)`); await page.waitForTimeout(Number(process.env.A26_SHOT_WAIT_MS || 700)); }
    const shot = await page.evaluate(`(()=>{const h=window.__h,c=window.__openClinXrDebugHoldCamera,b=h.bone;b.updateWorldMatrix(true,false);
      const lm=${JSON.stringify(LANDMARKS)};const V=c.position.constructor;const out={};
      const strand=h.strand; strand.updateWorldMatrix(true,false);
      for(const [k,p] of Object.entries(lm)){const v=new V(p[0],p[1],p[2]).applyMatrix4(strand.matrixWorld);const w=v.clone();v.project(c);
        out[k]={px:+(((v.x+1)/2)*${VW}).toFixed(2),py:+(((1-v.y)/2)*${VH}).toFixed(2),ndc_z:+v.z.toFixed(4),world:w.toArray().map(x=>+x.toFixed(4))}}
      let failed=null; for(let n=strand;n;n=n.parent){ if(n.userData?.strandHairAdvancedFailed){failed=n.userData.strandHairAdvancedFailed;break;} }
      return{cam_pos:c.position.toArray().map(x=>+x.toFixed(5)),cam_quat:c.quaternion.toArray().map(x=>+x.toFixed(6)),fov:c.fov,diagnostics:(strand.userData?.strandHairDiagnostics??null),advancedFailed:failed,
        bone_matrix:b.matrixWorld.elements.map(x=>+(x).toFixed(6)),strand_matrix:strand.matrixWorld.elements.map(x=>+(x).toFixed(6)),lodMeshes:(()=>{const a=[];strand.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uGuideTex)a.push({visible:o.visible,instanceCount:o.geometry.instanceCount})});return a})(),landmarks:out}})()`);
    res.push({ kind: "strand", d, view, ...shot });
    console.log(JSON.stringify({ view, cam_pos: shot.cam_pos, diag: shot.diagnostics?.activeShading, failed: shot.advancedFailed }));
    await shotPNG(path.join(out, `d${d}-${view}-strand.png`));
    if (process.env.A26_CONTROLS === "1" && SHADING === "advanced") {
      for (const ctl of ["noshadow", "notrans"] as const) {
        const uni = ctl === "noshadow" ? "uSelfShadowOn" : "uTransmissionOn";
        await page.evaluate(`(()=>{const st=window.__h.strand;st.traverse(o=>{if(o.isMesh&&o.material&&o.material.uniforms&&o.material.uniforms["${uni}"])o.material.uniforms["${uni}"].value=0;});})()`);
        await page.evaluate(`window.__virtStep(1000/60)`);
        await page.waitForTimeout(500);
        await shotPNG(path.join(out, `d${d}-${view}-strand-${ctl}.png`));
        res.push({ kind: "strand-control", control: ctl, view } as any);
        await page.evaluate(`(()=>{const st=window.__h.strand;st.traverse(o=>{if(o.isMesh&&o.material&&o.material.uniforms&&o.material.uniforms["${uni}"])o.material.uniforms["${uni}"].value=1;});})()`);
        await page.waitForTimeout(300);
      }
    }
  }
  await writeFile(path.join(out, "bench.json"), JSON.stringify(res, null, 1));
  if (!frozen && camPath) await writeFile(camPath, JSON.stringify(recorded, null, 1));
  await page.close();
} finally { await browser.close(); await stopPortlessDevServer(server.proc); }
