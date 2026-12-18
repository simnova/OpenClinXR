// A12 clinic-session recorder, shared by live-frozen-close.mts (nurse) and
// live-frozen-robert.mts (Robert), adapted from the A11 recorder. Once per
// frozen session it records the actual capsule uniforms and guide texture,
// plus posed-skin clearance for a superset candidate cohort (texture-root
// |azimuth| >= 99 deg and Y < -27 mm, margins around the frozen posterior
// >=160/-69 mm and wider >=102/-30 mm cohorts so the offline frozen-child
// selection is always covered), and the bind-to-posed displacement of the
// head+neck skin surface in groom space (relevant-zone vertices plus a
// per-candidate closest-anchor record). If a flexion session installed
// window.__flexLocal on the head bone, it is reapplied before measuring.
import { writeFile } from "node:fs/promises";
import path from "node:path";

export async function recordClinicInfo(page: any, out: string): Promise<any> {
  const clinicInfo: any = await page.evaluate(`(async()=>{
    const h=window.__h, strand=h.strand;
    let actor=strand; while(actor.parent && !actor.userData?.openClinXrAssetPath) actor=actor.parent;
    strand.updateWorldMatrix(true,false); actor.updateMatrixWorld(true);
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
    let clearance;
    try{
      clearance=measureClearance();
    }catch(e){ clearance={error:String(e&&e.message||e)}; }
    function measureClearance(){
      // A13 S3: measurement must NOT mutate the settled pose. The flex helper
      // (live-frozen-*.mts) imposes the articulated pose before the hair
      // update every frame; here we only snapshot chain-bone locals before
      // and after measuring and report any mutation.
      const flexSnap=()=>{
        const chain=globalThis.__flexChain;
        if(!chain) return {flex:false};
        let maxDQ=0,maxDP=0,maxDS=0;
        const bones=chain.map(e=>{
          const q=e.bone.quaternion.toArray(), p=e.bone.position.toArray(), s=e.bone.scale.toArray();
          for(let i=0;i<4;i++) maxDQ=Math.max(maxDQ,Math.abs(q[i]-e.quat[i]));
          for(let i=0;i<3;i++){ maxDP=Math.max(maxDP,Math.abs(p[i]-e.pos[i])); maxDS=Math.max(maxDS,Math.abs(s[i]-e.scale[i])); }
          return {name:e.name||e.bone.name};
        });
        return {flex:true,bones,maxQuatDev:maxDQ,maxPosDev:maxDP,maxScaleDev:maxDS,deg:globalThis.__flexDeg??null};
      };
      // Re-impose the identical settled flex locals synchronously (single JS
      // task: no frame can interleave), refresh hierarchy + skeletons, THEN
      // snapshot. The measurement below never writes bone locals.
      if(globalThis.__flexChain){
        for(const en of globalThis.__flexChain){ en.bone.position.set(en.pos[0],en.pos[1],en.pos[2]); en.bone.scale.set(en.scale[0],en.scale[1],en.scale[2]); en.bone.quaternion.set(en.quat[0],en.quat[1],en.quat[2],en.quat[3]); }
        if(globalThis.__flexActor){ globalThis.__flexActor.updateMatrixWorld(true); globalThis.__flexActor.traverse(o=>{ if(o.isSkinnedMesh){ try{o.skeleton.update();}catch(e){} } }); }
      }
      const flexBefore=flexSnap();
      actor.updateMatrixWorld(true);
      const V=strand.position.constructor;
      const geo=mesh.geometry;
      const aGuide=geo.getAttribute("aGuide"), aWeight=geo.getAttribute("aWeight"), aSeed=geo.getAttribute("aSeed"), aLen=geo.getAttribute("aLen");
      const P=u.uPoints.value, SEG=u.uSegments.value, SRC=u.uSource.value, CLUMP=u.uClump.value, FRIZZ=u.uFrizz.value, Wd=tex.image.width;
      const projEnabled=(u.uBodyProjection?.value??1)>=0.5;
      const pcg=(v)=>{ v=(Math.imul(v,747796405)+2891336453)>>>0; const word=Math.imul((((v>>>((v>>>28)+4))^v)>>>0),277803737)>>>0; return ((word>>>22)^word)>>>0; };
      const rand=(seed,k)=>pcg((seed^(Math.imul(k,0x9E3779B9)>>>0))>>>0)/4294967296;
      const guideAt=(g,s)=>{ const x=Math.min(Math.max(s,0),1)*(P-1); const fi=Math.floor(x); const i0=Math.min(fi,P-2); const f=x-fi;
        const a=(g*Wd+i0)*4, b=(g*Wd+i0+1)*4;
        return [data[a]+(data[b]-data[a])*f, data[a+1]+(data[b+1]-data[a+1])*f, data[a+2]+(data[b+2]-data[a+2])*f]; };
      const projectBody=(p)=>{
        if(!projEnabled) return p;
        let out=p.slice();
        for(let pass=0;pass<2;pass++) for(let i=0;i<capCount;i++){
          const a=capA[i], b=capB[i], r=a[3];
          const ab=[b[0]-a[0],b[1]-a[1],b[2]-a[2]]; const ab2=ab[0]*ab[0]+ab[1]*ab[1]+ab[2]*ab[2];
          let uu=ab2>1e-12?Math.min(Math.max(((out[0]-a[0])*ab[0]+(out[1]-a[1])*ab[1]+(out[2]-a[2])*ab[2])/ab2,0),1):0;
          const q=[a[0]+ab[0]*uu,a[1]+ab[1]*uu,a[2]+ab[2]*uu];
          let d=[out[0]-q[0],out[1]-q[1],out[2]-q[2]]; let dl=Math.hypot(d[0],d[1],d[2]);
          if(dl<r){
            if(dl<1e-8){ d=Math.abs(ab[0])<Math.abs(ab[1])?[0,-ab[2],ab[1]]:[-ab[2],0,ab[0]]; dl=Math.max(Math.hypot(d[0],d[1],d[2]),1); }
            out=[q[0]+d[0]*(r/dl),q[1]+d[1]*(r/dl),q[2]+d[2]*(r/dl)];
          }
        }
        return out;
      };
      const strandPoint=(c,t,applyProj)=>{
        let p;
        if(SRC>0.5){ p=guideAt(aGuide.getComponent(c,0),t); }
        else{
          const s=t*aLen.getComponent(c,0);
          const gp=[guideAt(aGuide.getComponent(c,0),s),guideAt(aGuide.getComponent(c,1),s),guideAt(aGuide.getComponent(c,2),s)];
          const w0=aWeight.getComponent(c,0), w1=aWeight.getComponent(c,1), w2=1-w0-w1;
          p=[0,1,2].map(ax=>w0*gp[0][ax]+w1*gp[1][ax]+w2*gp[2][ax]);
          const ct=CLUMP*t; p=p.map((v,ax)=>v+(gp[0][ax]-v)*ct);
          if(FRIZZ>0){
            const seed=aSeed.getComponent(c,0)>>>0;
            const av=[rand(seed,2),rand(seed,3),rand(seed,4)].map(x=>x*2-1);
            const bv=[rand(seed,5),rand(seed,6),rand(seed,7)].map(x=>x*2-1);
            const freq=2+3*rand(seed,8);
            const sa=Math.sin(6.28318530718*(freq*t+rand(seed,0))), cb=Math.cos(6.28318530718*(freq*t+rand(seed,1)));
            p=p.map((v,ax)=>v+FRIZZ*t*(sa*av[ax]+cb*bv[ax]));
          }
        }
        return applyProj?projectBody(p):p;
      };
      const count=aGuide.count;
      const posterior=[]; const candidates=[]; const candidateRootPre=[]; const sample=[];
      for(let c=0;c<count;c++){
        const rootPre=strandPoint(c,0,false);
        const az=Math.abs(Math.atan2(rootPre[0],rootPre[2])*180/Math.PI);
        const isPost=az>=160 && rootPre[1]<-0.069;
        if(isPost){
          posterior.push(c);
          if(sample.length<5) sample.push({child:c,rootPre,tipPre:strandPoint(c,1,false),rootPost:strandPoint(c,0,true),tipPost:strandPoint(c,1,true)});
        }
        if(az>=99 && rootPre[1]<-0.027){ candidates.push(c); candidateRootPre.push(rootPre); }
      }
      const toWorld=(p)=>{ const v=new V(p[0],p[1],p[2]).applyMatrix4(strand.matrixWorld); return [v.x,v.y,v.z]; };
      const rootsW=candidates.map(c=>toWorld(strandPoint(c,0,true)));
      const tipsW=candidates.map(c=>toWorld(strandPoint(c,1,true)));
      // skin triangles (world), filtered to a bbox around the candidates
      const skinMeshes=[]; const meshInfo=[];
      actor.traverse(o=>{ if(o.isMesh&&o.isSkinnedMesh){ const mats=(Array.isArray(o.material)?o.material:[o.material]).map(m=>m?.name??"").join(" ");
        if(/mpfb_skin/i.test(mats)) skinMeshes.push(o); }});
      if(!skinMeshes.length) actor.traverse(o=>{ if(o.isMesh&&o.isSkinnedMesh){ const mats=(Array.isArray(o.material)?o.material:[o.material]).map(m=>m?.name??"").join(" ");
        if(!/fitted_hair|scrub|footwear|eyes|teeth|tongue|brow|lash/i.test((o.name||"")+" "+mats)) skinMeshes.push(o); }});
      for(const sm of skinMeshes){ try{ sm.skeleton.update(); }catch(e){} }
      actor.updateMatrixWorld(true);
      const cand=[...rootsW,...tipsW];
      let lo=[1e9,1e9,1e9], hi=[-1e9,-1e9,-1e9];
      for(const p of cand) for(let ax=0;ax<3;ax++){ lo[ax]=Math.min(lo[ax],p[ax]); hi[ax]=Math.max(hi[ax],p[ax]); }
      const pad=0.04;
      const verts=[]; const tris=[];
      const tmp=new V();
      for(const sm of skinMeshes){
        const pos=sm.geometry.getAttribute("position"); if(!pos) continue;
        const base=verts.length/3;
        for(let i=0;i<pos.count;i++){ sm.getVertexPosition(i,tmp); tmp.applyMatrix4(sm.matrixWorld); verts.push(tmp.x,tmp.y,tmp.z); }
        const idxAttr=sm.geometry.getIndex();
        const nIdx=idxAttr?idxAttr.count:pos.count;
        let keptTris=0;
        for(let ti=0;ti+2<nIdx;ti+=3){
          const ia=base+(idxAttr?idxAttr.getX(ti):ti), ib=base+(idxAttr?idxAttr.getX(ti+1):ti+1), ic=base+(idxAttr?idxAttr.getX(ti+2):ti+2);
          const cx=(verts[ia*3]+verts[ib*3]+verts[ic*3])/3, cy=(verts[ia*3+1]+verts[ib*3+1]+verts[ic*3+1])/3, cz=(verts[ia*3+2]+verts[ib*3+2]+verts[ic*3+2])/3;
          if(cx<lo[0]-pad||cx>hi[0]+pad||cy<lo[1]-pad||cy>hi[1]+pad||cz<lo[2]-pad||cz>hi[2]+pad) continue;
          tris.push(ia,ib,ic); keptTris++;
        }
        meshInfo.push({name:sm.name||"",verts:(sm.geometry.getAttribute("position")?.count ?? 0),trisKept:keptTris});
      }
      const nTri=tris.length/3;
      const centroids=new Float64Array(nTri*3); const radii=new Float64Array(nTri);
      for(let ti=0;ti<nTri;ti++){
        const ia=tris[ti*3]*3, ib=tris[ti*3+1]*3, ic=tris[ti*3+2]*3;
        const cx=(verts[ia]+verts[ib]+verts[ic])/3, cy=(verts[ia+1]+verts[ib+1]+verts[ic+1])/3, cz=(verts[ia+2]+verts[ib+2]+verts[ic+2])/3;
        centroids[ti*3]=cx; centroids[ti*3+1]=cy; centroids[ti*3+2]=cz;
        radii[ti]=Math.max(Math.hypot(verts[ia]-cx,verts[ia+1]-cy,verts[ia+2]-cz),Math.hypot(verts[ib]-cx,verts[ib+1]-cy,verts[ib+2]-cz),Math.hypot(verts[ic]-cx,verts[ic+1]-cy,verts[ic+2]-cz));
      }
      const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
      const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
      const closestTri=(p,a,b,c)=>{
        const ab=sub(b,a), ac=sub(c,a), ap=sub(p,a);
        const d1=dot(ab,ap), d2=dot(ac,ap); if(d1<=0&&d2<=0) return a;
        const bp=sub(p,b); const d3=dot(ab,bp), d4=dot(ac,bp); if(d3>=0&&d4<=d3) return b;
        const vc=d1*d4-d3*d2; if(vc<=0&&d1>=0&&d3<=0){ const v=d1/(d1-d3); return [a[0]+ab[0]*v,a[1]+ab[1]*v,a[2]+ab[2]*v]; }
        const cp=sub(p,c); const d5=dot(ab,cp), d6=dot(ac,cp); if(d6>=0&&d5<=d6) return c;
        const vb=d5*d2-d1*d6; if(vb<=0&&d2>=0&&d6<=0){ const w=d2/(d2-d6); return [a[0]+ac[0]*w,a[1]+ac[1]*w,a[2]+ac[2]*w]; }
        const va=d3*d6-d5*d4; if(va<=0&&(d4-d3)>=0&&(d5-d6)>=0){ const w=(d4-d3)/((d4-d3)+(d5-d6)); const bc=sub(c,b); return [b[0]+bc[0]*w,b[1]+bc[1]*w,b[2]+bc[2]*w]; }
        const denom=1/(va+vb+vc); const v=vb*denom, w=vc*denom;
        return [a[0]+ab[0]*v+ac[0]*w,a[1]+ab[1]*v+ac[1]*w,a[2]+ab[2]*v+ac[2]*w];
      };
      const signedFor=(p)=>{
        let bestD2=Infinity, bestHit=null, bestN=null;
        for(let ti=0;ti<nTri;ti++){
          const cx=centroids[ti*3], cy=centroids[ti*3+1], cz=centroids[ti*3+2];
          const dc=Math.hypot(p[0]-cx,p[1]-cy,p[2]-cz);
          if(dc-radii[ti] > Math.sqrt(bestD2)) continue;
          const ia=tris[ti*3]*3, ib=tris[ti*3+1]*3, ic=tris[ti*3+2]*3;
          const a=[verts[ia],verts[ia+1],verts[ia+2]], b=[verts[ib],verts[ib+1],verts[ib+2]], c=[verts[ic],verts[ic+1],verts[ic+2]];
          const hit=closestTri(p,a,b,c);
          const d2=(p[0]-hit[0])**2+(p[1]-hit[1])**2+(p[2]-hit[2])**2;
          if(d2<bestD2){
            const ab=sub(b,a), ac=sub(c,a);
            let n=[ab[1]*ac[2]-ab[2]*ac[1],ab[2]*ac[0]-ab[0]*ac[2],ab[0]*ac[1]-ab[1]*ac[0]];
            const nl=Math.hypot(n[0],n[1],n[2])||1; n=[n[0]/nl,n[1]/nl,n[2]/nl];
            bestD2=d2; bestHit=hit; bestN=n;
          }
        }
        if(!bestHit) return null;
        return ((p[0]-bestHit[0])*bestN[0]+(p[1]-bestHit[1])*bestN[1]+(p[2]-bestHit[2])*bestN[2])*1000;
      };
      const stats=(arr)=>{
        const v=arr.filter(x=>x!==null).sort((x,y)=>x-y);
        if(!v.length) return {n:0};
        const q=(f)=>v[Math.min(v.length-1,Math.max(0,Math.ceil(f*v.length)-1))];
        return {n:v.length,minMm:+v[0].toFixed(3),p10Mm:+q(0.1).toFixed(3),p25Mm:+q(0.25).toFixed(3),medianMm:+q(0.5).toFixed(3),p75Mm:+q(0.75).toFixed(3),p90Mm:+q(0.9).toFixed(3),maxMm:+v[v.length-1].toFixed(3),countBelow0:v.filter(x=>x<0).length,countBelowMinus1mm:v.filter(x=>x<-1).length,countBelowMinus3mm:v.filter(x=>x<-3).length,countAbove10mm:v.filter(x=>x>10).length,countAbove20mm:v.filter(x=>x>20).length};
      };
      const rootsSigned=rootsW.map(signedFor), tipsSigned=tipsW.map(signedFor);
      const postPos=new Map(); candidates.forEach((c,i)=>{ if(posterior.includes(c)) postPos.set(c,i); });
      const postRootSigned=posterior.map(c=>rootsSigned[postPos.get(c)]);
      const postTipSigned=posterior.map(c=>tipsSigned[postPos.get(c)]);
      // Bind-to-posed skin displacement in groom space over the relevant zone
      // (head+neck triangles, centroid |azimuth| >= 90 deg, Y < -15 mm):
      // per-vertex records plus, per candidate root, its closest bind-triangle
      // anchor displacement and barycentric head/neck weights.
      let skinDisplacement=null;
      try{ skinDisplacement=measureSkinDisplacement(); }catch(e){ skinDisplacement={error:String(e&&e.message||e)}; }
      function measureSkinDisplacement(){
        const M4=strand.matrixWorld.constructor;
        const headBoneName=strand.parent ? strand.parent.name : "head";
        const boneToGroom=new M4().copy(strand.matrix).invert();
        actor.updateMatrixWorld(true);
        for(const sm of skinMeshes){ try{ sm.skeleton.update(); }catch(e){} }
        actor.updateMatrixWorld(true);
        strand.updateWorldMatrix(true,false);
        const groomInv=new M4().copy(strand.matrixWorld).invert();
        const vrecs=[]; const vindex=new Map(); const btris=[]; const allTris=[]; const meshDiag=[];
        const tmpV=new V();
        skinMeshes.forEach((sm,mi)=>{
          const bones=sm.skeleton.bones;
          const headIdx=bones.findIndex(b=>b.name===headBoneName);
          if(headIdx<0) return;
          const neckIdxs=new Set(); bones.forEach((b,bi)=>{ if(String(b.name).toLowerCase().startsWith("neck")) neckIdxs.add(bi); });
          const inverse=sm.skeleton.boneInverses[headIdx]; if(!inverse) return;
          meshDiag.push({meshIndex:mi,bones:bones.length,headIdx,headName:bones[headIdx] ? bones[headIdx].name : null,indexCount:(sm.geometry.getIndex() ? sm.geometry.getIndex().count : pos.count),verts:(sm.geometry.getAttribute("position")?.count ?? 0)});
          const toGroom=boneToGroom.clone().multiply(inverse).multiply(sm.bindMatrix);
          const pos=sm.geometry.getAttribute("position"), joints=sm.geometry.getAttribute("skinIndex"), weights=sm.geometry.getAttribute("skinWeight");
          if(!pos||!joints||!weights) return;
          const headWAt=(i)=>{ let s=0; for(let k=0;k<4;k++) if(joints.getComponent(i,k)===headIdx) s+=weights.getComponent(i,k); return s; };
          const neckWAt=(i)=>{ let s=0; for(let k=0;k<4;k++) if(neckIdxs.has(joints.getComponent(i,k))) s+=weights.getComponent(i,k); return s; };
          const bindPos=(i)=>{ tmpV.fromBufferAttribute(pos,i).applyMatrix4(toGroom); return [tmpV.x,tmpV.y,tmpV.z]; };
          const recFor=(i)=>{
            const key=mi+":"+i; let r=vindex.get(key);
            if(!r){ r={mesh:mi,vertex:i,idx:vrecs.length,headW:+headWAt(i).toFixed(4),neckW:+neckWAt(i).toFixed(4),bind:bindPos(i)}; vindex.set(key,r); vrecs.push(r); }
            return r;
          };
          const idxAttr=sm.geometry.getIndex(); const nIdx=idxAttr?idxAttr.count:pos.count;
          for(let ti=0;ti+2<nIdx;ti+=3){
            const ia=idxAttr?idxAttr.getX(ti):ti, ib=idxAttr?idxAttr.getX(ti+1):ti+1, ic=idxAttr?idxAttr.getX(ti+2):ti+2;
            const ha=headWAt(ia)+neckWAt(ia), hb=headWAt(ib)+neckWAt(ib), hc=headWAt(ic)+neckWAt(ic);
            if(!(ha>0.5&&hb>0.5&&hc>0.5)) continue;
            meshDiag[meshDiag.length-1].eligibleTris=((meshDiag[meshDiag.length-1].eligibleTris||0)+1);
            const ra=recFor(ia), rb=recFor(ib), rc=recFor(ic);
            allTris.push([ra.idx,rb.idx,rc.idx]); // A13 S1: full eligible bind surface connectivity
            const cen=[(ra.bind[0]+rb.bind[0]+rc.bind[0])/3,(ra.bind[1]+rb.bind[1]+rc.bind[1])/3,(ra.bind[2]+rb.bind[2]+rc.bind[2])/3];
            const azc=Math.abs(Math.atan2(cen[0],cen[2])*180/Math.PI);
            if(!(azc>=90 && cen[1]<-0.015)) continue;
            btris.push([ra,rb,rc]);
          }
        });
        for(const r of vrecs){
          const sm=skinMeshes[r.mesh];
          sm.getVertexPosition(r.vertex,tmpV); tmpV.applyMatrix4(sm.matrixWorld); tmpV.applyMatrix4(groomInv);
          r.posed=[tmpV.x,tmpV.y,tmpV.z];
          r.dispMm=[(tmpV.x-r.bind[0])*1000,(tmpV.y-r.bind[1])*1000,(tmpV.z-r.bind[2])*1000];
        }
        const baryOf=(p,a,b,c)=>{
          const ab=sub(b,a), ac=sub(c,a), ap=sub(p,a);
          const d00=dot(ab,ab), d01=dot(ab,ac), d11=dot(ac,ac), den=d00*d11-d01*d01;
          if(Math.abs(den)<1e-18) return [1,0,0];
          const d20=dot(ap,ab), d21=dot(ap,ac);
          let v=(d11*d20-d01*d21)/den, w=(d00*d21-d01*d20)/den, u=1-v-w;
          u=Math.min(Math.max(u,0),1); v=Math.min(Math.max(v,0),1); w=Math.min(Math.max(w,0),1);
          const s=u+v+w||1; return [u/s,v/s,w/s];
        };
        const anchors=candidates.map((c,ci)=>{
          const p=candidateRootPre[ci];
          let bestD2=Infinity, bestTri=null, bestHit=null;
          for(const t of btris){
            const hit=closestTri(p,t[0].bind,t[1].bind,t[2].bind);
            const d2=(p[0]-hit[0])**2+(p[1]-hit[1])**2+(p[2]-hit[2])**2;
            if(d2<bestD2){ bestD2=d2; bestTri=t; bestHit=hit; }
          }
          if(!bestTri) return {child:c,distMm:null};
          const bc=baryOf(bestHit,bestTri[0].bind,bestTri[1].bind,bestTri[2].bind);
          const posedA=[0,1,2].map(ax=>bc[0]*bestTri[0].posed[ax]+bc[1]*bestTri[1].posed[ax]+bc[2]*bestTri[2].posed[ax]);
          return {child:c,anchorMesh:bestTri[0].mesh,distMm:+Math.sqrt(bestD2).toFixed(6)*1000,
            weightedHeadW:+(bc[0]*bestTri[0].headW+bc[1]*bestTri[1].headW+bc[2]*bestTri[2].headW).toFixed(4),
            weightedNeckW:+(bc[0]*bestTri[0].neckW+bc[1]*bestTri[1].neckW+bc[2]*bestTri[2].neckW).toFixed(4),
            anchorDispMm:[0,1,2].map(ax=>+((posedA[ax]-bestHit[ax])*1000).toFixed(3)),
            anchorBind:bestHit.map(x=>+x.toFixed(6)), anchorPosed:posedA.map(x=>+x.toFixed(6))};
        });
        return {headBoneName, meshDiag, vertices:vrecs.map(r=>({mesh:r.mesh,vertex:r.vertex,headW:r.headW,neckW:r.neckW,bind:r.bind.map(x=>+x.toFixed(6)),posed:r.posed.map(x=>+x.toFixed(6)),dispMm:r.dispMm.map(x=>+x.toFixed(3))})),
          triangles:btris.length, anchors, bindTriangles:allTris, zoneTriangles:btris.map(t=>t.map(r=>r.idx))};
      }
      const flexAfter=flexSnap();
      return {
        flexConfirm:{before:flexBefore,after:flexAfter,
          mutated: !!(flexBefore.flex&&flexAfter.flex&&(flexAfter.maxQuatDev>1e-6||flexAfter.maxPosDev>1e-9||flexAfter.maxScaleDev>1e-9))},
        segments:SEG, source:SRC, bodyProjection:(u.uBodyProjection?.value??null),
        posteriorRoots:posterior.length, posteriorChildIndices:posterior,
        roots:stats(postRootSigned), tips:stats(postTipSigned),
        rootClearanceMm:postRootSigned.map(x=>x===null?null:+x.toFixed(3)),
        tipClearanceMm:postTipSigned.map(x=>x===null?null:+x.toFixed(3)),
        candidateChildIndices:candidates,
        candidateRootClearanceMm:rootsSigned.map(x=>x===null?null:+x.toFixed(3)),
        candidateTipClearanceMm:tipsSigned.map(x=>x===null?null:+x.toFixed(3)),
        samplePosteriorChildren: sample.map(s=>({child:s.child,rootPre:s.rootPre.map(x=>+x.toFixed(6)),rootPost:s.rootPost.map(x=>+x.toFixed(6)),tipPost:s.tipPost.map(x=>+x.toFixed(6))})),
        skinMeshes:meshInfo, trianglesUsed:nTri,
        candidateBbox:{lo,hi},
        skinDisplacement,
      };
    }
    return {sha1,width:tex.image.width,height:tex.image.height,byteLength:bytes.byteLength,b64:btoa(bin),lods,capsulesInfo,clearance};
  })()`);
  if ((clinicInfo as any)?.error) throw new Error(`clinic-info: ${(clinicInfo as any).error}`);
  const { b64, ...summary } = clinicInfo as Record<string, unknown>;
  await writeFile(path.join(out, "guides-clinic.json"), JSON.stringify(summary, null, 1));
  if (b64) await writeFile(path.join(out, "guides-clinic.bin"), Buffer.from(b64 as string, "base64"));
  await writeFile(path.join(out, "capsules-clinic.json"), JSON.stringify((summary as any).capsulesInfo, null, 1));
  await writeFile(path.join(out, "posed-clearance.json"), JSON.stringify((summary as any).clearance, null, 1));
  const cl = (summary as any).clearance ?? {};
  console.log("clinicInfo", JSON.stringify({
    sha1: (summary as any).sha1, capsules: (summary as any).capsulesInfo?.count,
    bodyProjection: (summary as any).capsulesInfo?.bodyProjection,
    posteriorRoots: cl.posteriorRoots, roots: cl.roots, tips: cl.tips,
    skinMeshes: cl.skinMeshes, trianglesUsed: cl.trianglesUsed, clearanceError: cl.error ?? null,
  }));
  return summary;
}
