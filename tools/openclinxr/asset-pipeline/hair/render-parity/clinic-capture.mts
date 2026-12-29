// Clinic capture: live app session (scenario, shipped groom, shipped
// default shading unless CAPTURE_SHADING=advanced), frozen at a settled
// pose, photographed from head-relative cameras at CAPTURE_DISTANCE_M
// (default 0.75 m) or from a frozen camera file (CLINIC_CAMJSON).
// Freeze protocol: with CAPTURE_FREEZE_EXPORT=1 the settled guides/capsules
// are recorded once (guides-clinic.bin/.json beside the captures); later
// sessions inject that bin via CAPTURE_GUIDES_BIN through the runtime's
// atomic installFrozenGuides, and refuse on any sha/density mismatch.
// Each view also writes landmarks-app-<view>.json (app-geometry root/mid/tip
// projections) for compare-images.py --landmarks.
// Usage: LANDMARKS_JSON=points.json CAPTURE_VIEWS=front,profile_p \
//   tsx clinic-capture.mts <out> <scenario> <stem>
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { withPortlessServer } from "@openclinxr/station-render-parity";

const [out = "", sc = "", stem = ""] = process.argv.slice(2);
const camPath = process.env.CLINIC_CAMJSON || process.env.CAPTURE_CAMJSON || "";
const lmPath = process.env.LANDMARKS_JSON || process.env.CAPTURE_LANDMARKS_JSON || "";
const guidesBinPath = process.env.CAPTURE_GUIDES_BIN || process.env.A28_GUIDES_BIN || "";
const freezeExport = process.env.CAPTURE_FREEZE_EXPORT === "1" || process.env.A28_FREEZE_EXPORT === "1";
const DISTANCE_M = Number(process.env.CAPTURE_DISTANCE_M || "0.75");
if (!out || !sc || !stem) { console.error("usage: clinic-capture.mts <out> <scenario> <stem> (LANDMARKS_JSON required)"); process.exit(2); }
if (!lmPath || !existsSync(lmPath)) { console.error(`LANDMARKS_JSON missing/unreadable: ${lmPath}`); process.exit(2); }
if (guidesBinPath && !existsSync(guidesBinPath)) { console.error(`CAPTURE_GUIDES_BIN missing: ${guidesBinPath}`); process.exit(2); }
if (!Number.isFinite(DISTANCE_M) || DISTANCE_M <= 0) { console.error(`CAPTURE_DISTANCE_M must be a positive number: ${process.env.CAPTURE_DISTANCE_M}`); process.exit(2); }
let frozen: any = null;
if (camPath && existsSync(camPath)) { try { frozen = JSON.parse(readFileSync(camPath, "utf8")); } catch { frozen = null; } }
let LANDMARKS: Record<string, [number, number, number]>;
try { LANDMARKS = JSON.parse(readFileSync(lmPath, "utf8")); } catch (e) { console.error(`LANDMARKS_JSON unreadable: ${lmPath}: ${String(e)}`); process.exit(2); }
const VIEWS = ((process.env.CAPTURE_VIEWS || process.env.A28_VIEWS || process.env.A18_VIEWS || "front,front34,profile_p,profile_m,rear34,rear").split(",").map((s: string) => s.trim()).filter(Boolean)) as unknown as readonly string[];
const YAW_DEG: Record<string, number> = { front: 0, front34: 45, profile_p: 90, profile_m: -90, rear34: 135, rear: 180 };
const VW0 = Number(process.env.CAPTURE_VIEWPORT_W || process.env.A28_VIEWPORT_W || 1280), VH0 = Number(process.env.CAPTURE_VIEWPORT_H || process.env.A28_VIEWPORT_H || 1000);
const VW = VW0, VH = VH0;
const SHADING = process.env.CAPTURE_SHADING || process.env.A28_SHADING || process.env.A26_SHADING || "legacy";
const EXTRA_QS = process.env.CAPTURE_EXTRA_QS || process.env.A28_EXTRA_QS || process.env.A26_EXTRA_QS || "";
const distTag = String(DISTANCE_M);

const W = process.cwd();
const { chromium } = await import(path.join(W, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));
const { spawnPortlessDevServer, stopPortlessDevServer } = await import(path.join(W, "tools/openclinxr/evidence/lib/portless-server.ts"));
await mkdir(out, { recursive: true });
await withPortlessServer(
  { spawnPortlessDevServer, stopPortlessDevServer },
  { filter: "@openclinxr/ui-xr", cwd: W, readyTimeoutMs: 180_000 },
  async (server) => {
    const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
    const res: any[] = [];
    try {
      const page = await browser.newPage({ viewport: { width: VW, height: VH }, deviceScaleFactor: 1 });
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

      const lightsInfo: any = await page.evaluate(`(()=>{const scene=window.__openClinXrDebugScene;const r=window.__h.r;const lights=[];
        scene.traverse(o=>{if(o.isLight){const e={type:o.type,name:o.name||"",intensity:o.intensity};try{e.color=o.color.toArray()}catch{}try{e.hex=o.color.getHexString()}catch{}
          try{const p=new (o.position.constructor)();o.getWorldPosition(p);e.worldPosition=p.toArray()}catch{}
          if(o.target){try{e.targetPosition=o.target.position.toArray()}catch{}}lights.push(e)}});
        return{lights,renderer:r?{toneMapping:r.toneMapping,toneMappingExposure:r.toneMappingExposure,outputColorSpace:String(r.outputColorSpace)}:null,sceneBackground:scene.background?String(scene.background.type||typeof scene.background):null}})()`);
      await writeFile(path.join(out, "lights.json"), JSON.stringify(lightsInfo, null, 1));
      console.log("lights", JSON.stringify(lightsInfo).slice(0, 800));

      // Freeze export: settled guides/capsules/groom matrix, once, before shots.
      let frozenBin: Buffer | null = null;
      let frozenSha1 = "";
      let frozenCapsulesInfo: any = null;
      if (freezeExport) {
        const clinicInfo: any = await page.evaluate(`(async()=>{
          const strand=window.__h.strand;
          strand.updateWorldMatrix(true,false);
          let mesh=null; strand.traverse(o=>{if(!mesh&&o.visible&&o.isMesh&&o.material?.uniforms?.uGuideTex)mesh=o});
          if(!mesh) strand.traverse(o=>{if(!mesh&&o.isMesh&&o.material?.uniforms?.uGuideTex)mesh=o});
          if(!mesh) return {error:"no guide mesh"};
          const u=mesh.material.uniforms; const tex=u.uGuideTex.value; const data=tex.image.data;
          const bytes=new Uint8Array(data.buffer,data.byteOffset,data.byteLength);
          const dig=await crypto.subtle.digest('SHA-1',bytes); const sha1=Array.from(new Uint8Array(dig)).map(x=>x.toString(16).padStart(2,'0')).join('');
          let bin=""; for(let i=0;i<bytes.length;i+=32768){bin+=String.fromCharCode(...bytes.subarray(i,i+32768))}
          const capCount=u.uBodyCapsuleCount?.value??0;
          const capA=(u.uBodyCapsuleA?.value||[]).map(v=>v.toArray()); const capB=(u.uBodyCapsuleB?.value||[]).map(v=>v.toArray());
          const packed=[]; for(let i=0;i<capCount;i++)packed.push(capA[i][0],capA[i][1],capA[i][2],capB[i][0],capB[i][1],capB[i][2],capA[i][3]);
          const capsulesInfo={count:capCount,packed,rawA:capA,rawB:capB,bodyProjection:(u.uBodyProjection?.value??null),groomMatrixWorld:Array.from(strand.matrixWorld.elements),guideTexWidth:tex.image.width,guideTexHeight:tex.image.height,skinBindingStats:(strand.userData?.skinBindingStats??null)};
          const lods=[]; strand.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uGuideTex)lods.push({visible:o.visible,instanceCount:o.geometry.instanceCount})});
          return {sha1,width:tex.image.width,height:tex.image.height,byteLength:bytes.byteLength,b64:btoa(bin),lods,capsulesInfo};
        })()`);
        if ((clinicInfo as any)?.error) throw new Error(`clinic-info: ${(clinicInfo as any).error}`);
        const { b64, ...summary } = clinicInfo as Record<string, unknown>;
        await writeFile(path.join(out, "guides-clinic.json"), JSON.stringify(summary, null, 1));
        if (b64) await writeFile(path.join(out, "guides-clinic.bin"), Buffer.from(b64 as string, "base64"));
        await writeFile(path.join(out, "capsules-clinic.json"), JSON.stringify((summary as any).capsulesInfo, null, 1));
        frozenBin = await readFile(path.join(out, "guides-clinic.bin"));
        frozenCapsulesInfo = (summary as any).capsulesInfo ?? null;
        frozenSha1 = String((summary as any).sha1 || "");
        const expect = createHash("sha1").update(frozenBin).digest("hex");
        if (frozenSha1 && expect !== frozenSha1) throw new Error(`frozen bin sha1 ${expect} != recorded ${frozenSha1}`);
        frozenSha1 = expect;
        console.log("frozen guides", frozenSha1, frozenBin.byteLength);
      }
      if (guidesBinPath) {
        frozenBin = await readFile(guidesBinPath);
        frozenSha1 = createHash("sha1").update(frozenBin).digest("hex");
        console.log("injecting frozen guides", guidesBinPath, frozenSha1, frozenBin.byteLength);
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

      // Install the frozen snapshot through the runtime's atomic operation
      // (guides + capsules + groom transform + immediate density rebake).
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

      const shotPNG = async (file: string) => {
        // Drain the GPU queue before screenshot: stop the RAF loop once, render
        // one frame through the patched pass, and read back 1px so the
        // compositor screenshot cannot capture an incomplete buffer.
        await page.evaluate(`(()=>{const r=window.__h?.r;const scene=window.__openClinXrDebugScene;const cam=window.__openClinXrDebugHoldCamera;if(!r||!scene||!cam)return;try{if(!window.__loopStopped){window.__loopStopped=true;r.setAnimationLoop(null);}r.render(scene,cam);const gl=r.getContext();const px=new Uint8Array(4);gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px);}catch(e){}})()`);
        await page.screenshot({ path: file, timeout: Number(process.env.CAPTURE_SCREENSHOT_TIMEOUT_MS || process.env.A28_SCREENSHOT_TIMEOUT_MS || 60000) });
      };

      const recorded: any = {};
      for (const view of VIEWS) {
        const d = DISTANCE_M, fov = 32;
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
            c.position.copy(centre).addScaledVector(off,${d});c.up.copy(Z.clone().multiplyScalar(-1));c.fov=${fov};c.near=0.02;c.aspect=${VW}/${VH};
            c.lookAt(centre);c.updateProjectionMatrix();c.updateMatrixWorld(true);window.__openClinXrDebugHoldCamera=c;
            return{position:c.position.toArray(),quaternion:c.quaternion.toArray(),fov:c.fov,aspect:c.aspect,centre:centre.toArray(),X:X.toArray(),Y:Y.toArray(),Z:Z.toArray(),bone_matrix:e.map(x=>+x.toFixed(6))}})()`);
          recorded[view] = { position: (cam as any).position, quaternion: (cam as any).quaternion, fov: (cam as any).fov, aspect: (cam as any).aspect, yawDeg: 999, centre: (cam as any).centre, X: (cam as any).X, Y: (cam as any).Y, Z: (cam as any).Z, bone_matrix: (cam as any).bone_matrix };
          console.log("recorded crown", view, JSON.stringify({ centre: (cam as any).centre }));
        } else {
          if (!(view in YAW_DEG)) throw new Error(`unknown clinic view ${view} (known: ${Object.keys(YAW_DEG).join(",")}, crown)`);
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
        await page.waitForTimeout(Number(process.env.CAPTURE_SHOT_WAIT_MS || process.env.A28_SHOT_WAIT_MS || 700));

        const shot = await page.evaluate(`(()=>{const h=window.__h,c=window.__openClinXrDebugHoldCamera,b=h.bone;b.updateWorldMatrix(true,false);
          const lm=${JSON.stringify(LANDMARKS)};const V=c.position.constructor;const out={};
          const strand=h.strand; strand.updateWorldMatrix(true,false);
          for(const [k,p] of Object.entries(lm)){const v=new V(p[0],p[1],p[2]).applyMatrix4(strand.matrixWorld);const w=v.clone();v.project(c);
            out[k]={px:+(((v.x+1)/2)*${VW0}).toFixed(2),py:+(((1-v.y)/2)*${VH0}).toFixed(2),ndc_z:+v.z.toFixed(4),world:w.toArray().map(x=>+x.toFixed(4))}}
          let failed=null; for(let n=strand;n;n=n.parent){ if(n.userData?.strandHairAdvancedFailed){failed=n.userData.strandHairAdvancedFailed;break;} }
          return{cam_pos:c.position.toArray().map(x=>+x.toFixed(5)),cam_quat:c.quaternion.toArray().map(x=>+x.toFixed(6)),fov:c.fov,
            cam_matrixWorld:c.matrixWorld.elements.map(x=>+x.toFixed(8)),cam_projection:c.projectionMatrix.elements.map(x=>+x.toFixed(8)),
            diagnostics:(strand.userData?.strandHairDiagnostics??null),advancedFailed:failed,guidesSha1:${JSON.stringify(frozenSha1)},
            bone_matrix:b.matrixWorld.elements.map(x=>+(x).toFixed(6)),strand_matrix:strand.matrixWorld.elements.map(x=>+(x).toFixed(6)),lodMeshes:(()=>{const a=[];strand.traverse(o=>{if(o.isMesh&&o.material?.uniforms?.uGuideTex)a.push({visible:o.visible,instanceCount:o.geometry.instanceCount})});return a})(),landmarks:out}})()`);
        res.push({ kind: "strand", d, view, ...shot });
        console.log(JSON.stringify({ view, cam_pos: shot.cam_pos, diag: shot.diagnostics?.activeShading, failed: shot.advancedFailed, densityRev: shot.diagnostics?.densityRevision, densityGuideRev: shot.diagnostics?.densityGuideRevision }));

        // App-geometry landmarks for the canonical registration check (root/mid/tip
        // of distributed children incl. hanging posterior strands).
        if (process.env.CAPTURE_LANDMARKS !== "0" && process.env.A28_LANDMARKS !== "0") {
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
            const guideFreeAt=(g,s)=>{ const x=Math.min(Math.max(s,0),1)*(P-1); const fi=Math.floor(x); const i0=Math.min(fi,P-2); const f=x-fi;
              const a=(g*Wd+i0)*4, b=(g*Wd+i0+1)*4;
              return data[a+3]+(data[b+3]-data[a+3])*f; };
            const projectBody=(p,free=1)=>{ if(!projEnabled) return p; let out=p.slice(); const orig=p.slice();
              for(let pass=0;pass<2;pass++) for(let i=0;i<capCount;i++){ const a=capA[i], b=capB[i], r=a[3];
                const ab=[b[0]-a[0],b[1]-a[1],b[2]-a[2]]; const ab2=ab[0]*ab[0]+ab[1]*ab[1]+ab[2]*ab[2];
                let uu=ab2>1e-12?Math.min(Math.max(((out[0]-a[0])*ab[0]+(out[1]-a[1])*ab[1]+(out[2]-a[2])*ab[2])/ab2,0),1):0;
                const q=[a[0]+ab[0]*uu,a[1]+ab[1]*uu,a[2]+ab[2]*uu];
                let dd=[out[0]-q[0],out[1]-q[1],out[2]-q[2]]; let dl=Math.hypot(dd[0],dd[1],dd[2]);
                if(dl<r){ if(dl<1e-8){ dd=Math.abs(ab[0])<Math.abs(ab[1])?[0,-ab[2],ab[1]]:[-ab[2],0,ab[0]]; dl=Math.max(Math.hypot(dd[0],dd[1],dd[2]),1); }
                  out=[q[0]+dd[0]*(r/dl),q[1]+dd[1]*(r/dl),q[2]+dd[2]*(r/dl)]; } }
              { let tw=Math.min(Math.max(free/0.15,0),1); tw=tw*tw*(3-2*tw); if(tw<=0) return orig; if(tw<1) out=orig.map((v,ax)=>v+(out[ax]-v)*tw); }
              return out; };
            const strandPoint=(c,t)=>{ let p; let free=1;
              if(SRC>0.5){ p=guideAt(aGuide.getComponent(c,0),t); free=guideFreeAt(aGuide.getComponent(c,0),t); }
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
                  p=p.map((v,ax)=>v+FRIZZ*t*(sa*av[ax]+cb*bv[ax])); }
                free=w0*guideFreeAt(aGuide.getComponent(c,0),s)+w1*guideFreeAt(aGuide.getComponent(c,1),s)+w2*guideFreeAt(aGuide.getComponent(c,2),s); }
              return projectBody(p,free); };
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

        await shotPNG(path.join(out, `d${distTag}-${view}-strand.png`));
      }
      await writeFile(path.join(out, "bench.json"), JSON.stringify(res, null, 1));
      if (!frozen && camPath) await writeFile(camPath, JSON.stringify(recorded, null, 1));
      await page.close();
    } finally {
      await browser.close();
    }
  },
);
console.log("CLINIC_CAPTURE_DONE", stem, SHADING, distTag);
