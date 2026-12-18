// A35 S3 (adapted) CPU secondary-transport diagnostic: with the SAME frame boundary
// radiance (from the new harness readback), solve the shared DO transport on
// each consumer's OWN physical-frame density field (harness canonical-owner
// field vs runtime live-bake field, independently built) and compare the
// indirect fields voxelwise; compare harness/runtime boundary axes and
// injected power from the browser readbacks; and verify sample-to-cluster
// assignment identity between world-metric and frame-metric selection.
// Usage: tsx a34-secondary-diagnostic.mts <storeRoot> <r27Dir> <evidenceR35> <outJson> <repoRoot>
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

const STORE = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const DIR27 = process.argv[3] ?? path.join(STORE, "r27");
const E = process.argv[4] ?? path.join(STORE, "r34");
const OUT = process.argv[5] ?? path.join(E, "secondary-diagnostic-a35.json");
const ROOT = process.argv[6] ?? process.cwd();
const dist = (p: string): string => path.join(ROOT, "packages/openclinxr/xr-scene/dist", p);
const fileMod: any = await import(dist("strand-hair/strand-hair-file.js"));
const odMod: any = await import(dist("strand-hair/hair-optical-depth.js"));
const canMod: any = await import(dist("parity/parity-canonical.js"));
const frameMod: any = await import(dist("strand-hair/hair-transport-frame.js"));
const msMod: any = await import(dist("strand-hair/hair-multiple-scattering.js"));
const hdriMod: any = await import(dist("strand-hair/hdri-scan.js"));
const { parseStrandHair, bakeHairOcclusion } = fileMod;
const { buildConservativeDensity } = odMod;
const { parseCanonicalHair } = canMod;
const { transportFrameFromMatrix4, transformWorldPointToFrame, transformWorldDirToFrame } = frameMod;
const { coarsenKappaField, solveMultipleScattering, TRANSPORT_CELL_M, DEFAULT_TRANSPORT_ORDERS } = msMod;

type V3 = [number, number, number];
function loadEvidence(capdir: string): any {
  const fs = readdirSync(capdir).filter((f: string) => f.endsWith("evidence.json"));
  if (!fs.length) throw new Error(`no evidence in ${capdir}`);
  return JSON.parse(readFileSync(path.join(capdir, fs[0] as string), "utf8"));
}
const result: Record<string, unknown> = {
  method: "shared frame boundary (harness readback) solved on each consumer-independent frame density field via production solveMultipleScattering; boundary/injected comparison from browser readbacks; cluster assignment identity world-dot vs frame-dot on the deterministic 1024 HDRI samples",
};

for (const slug of ["nurse", "robert"] as const) {
  const view = slug === "nurse" ? "profile_p" : "rear34";
  const evH = loadEvidence(path.join(E, `cap-advanced-a31combined-env1024-${slug}-a27-a35final-${view}`));
  const evR = loadEvidence(path.join(E, `cap-appadvanced-cluster-a31combined-env1024-${slug}-a28-clinicreplay-a35final-${view}`));
  const ah = evH.parity.advancedHair;
  const sd = evR.appAdvancedHairDraw?.strandDiagnostics;
  if (!ah || !sd) throw new Error(`${slug}: missing readbacks`);
  if (!sd.transportBoundaryAxes || !sd.transportFrame) throw new Error(`${slug}: runtime diag lacks transportBoundaryAxes/transportFrame (stale dist?) — refusing`);
  if (!ah.transportFrame) throw new Error(`${slug}: harness readback lacks transportFrame — refusing`);
  const boundaryH: number[][] = ah.transport.boundaryRadianceAxes;
  const boundaryR: number[][] = sd.transportBoundaryAxes;
  let bndMaxAbs = 0;
  const bndPerAxis: Record<string, unknown> = {};
  for (let ax = 0; ax < 6; ax++) {
    const diffs = [0, 1, 2].map((c) => Math.abs((boundaryH[ax]![c] as number) - (boundaryR[ax]![c] as number)));
    bndMaxAbs = Math.max(bndMaxAbs, ...diffs);
    bndPerAxis[`axis${ax}`] = { harness: boundaryH[ax], runtime: boundaryR[ax], absDiff: diffs };
  }
  const injH: number[] = ah.transport.energy.injected;
  const injR: number[] = sd.transportEnergy.injected;
  const injRel = [0, 1, 2].map((c) => Math.abs((injR[c] as number) - (injH[c] as number)) / Math.max(Math.abs(injH[c] as number), 1e-30));
  const imbH = [0, 1, 2].map((c) => Math.abs(ah.transport.energy.residual[c] as number) / Math.max(Math.abs(injH[c] as number), 1e-30));
  const imbR = [0, 1, 2].map((c) => Math.abs(sd.transportEnergy.residual[c] as number) / Math.max(Math.abs(injR[c] as number), 1e-30));

  // Independent CPU fields in the shared frame.
  const groomPath = path.join(STORE, slug === "nurse" ? "r20/new-N/hair.cxrhair" : "r21/new-R/hair.cxrhair");
  const data = parseStrandHair(readFileSync(groomPath).buffer);
  const frozenDir = path.join(DIR27, `clinic-${slug}-advanced`);
  const bin = readFileSync(path.join(frozenDir, "guides-clinic.bin"));
  const frozen = new Float32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
  const clinic = JSON.parse(readFileSync(path.join(frozenDir, "guides-clinic.json"), "utf8"));
  const groomM: number[] = clinic.capsulesInfo.groomMatrixWorld;
  const frame = transportFrameFromMatrix4(groomM);
  const hair = parseCanonicalHair(readFileSync(path.join(DIR27, `canonical-clinic-${slug}-a27.bin`)).buffer);
  const nPts = hair.childCount * hair.pointsPerChild;
  const cPointsF = new Float32Array(nPts * 3);
  const cDiams = new Float32Array(nPts);
  for (let i = 0; i < nPts; i++) {
    const b = i * 5;
    const pf = transformWorldPointToFrame(frame, [hair.records[b] as number, hair.records[b + 1] as number, hair.records[b + 2] as number]);
    cPointsF[i * 3] = pf[0]; cPointsF[i * 3 + 1] = pf[1]; cPointsF[i * 3 + 2] = pf[2];
    cDiams[i] = 2 * (hair.records[b + 3] as number);
  }
  const fieldH = buildConservativeDensity({ childCount: hair.childCount, pointsPerChild: hair.pointsPerChild, points: cPointsF, diameters: cDiams, cellM: 0.005 });
  const kappaH = new Float32Array(fieldH.values.length);
  const volH = fieldH.grid.cell ** 3;
  for (let i = 0; i < kappaH.length; i++) kappaH[i] = (fieldH.values[i] as number) / volH;
  const occ = bakeHairOcclusion(data, frozen,
    clinic.capsulesInfo.bodyProjection === 1 ? { capsulesPacked: clinic.capsulesInfo.packed, enabled: true } : undefined,
    { groomMatrixWorld: groomM });
  const rgrid = { min: occ.densityMin, cell: occ.densityCell, nx: occ.densityNx, ny: occ.densityNy, nz: occ.densityNz };
  const coarseH = coarsenKappaField(kappaH, fieldH.grid, TRANSPORT_CELL_M);
  const coarseR = coarsenKappaField(occ.densityRaw, rgrid, TRANSPORT_CELL_M);
  const material = ah.fibreMaterial;
  const solveH = solveMultipleScattering({
    densityKappa: coarseH.kappa, grid: coarseH.grid,
    boundaryRadianceAxes: boundaryH as [number, number, number][],
    material, transmissionOn: ah.transmission !== false, orders: DEFAULT_TRANSPORT_ORDERS, retainDirections: true,
  });
  const solveR = solveMultipleScattering({
    densityKappa: coarseR.kappa, grid: coarseR.grid,
    boundaryRadianceAxes: boundaryH as [number, number, number][],
    material, transmissionOn: ah.transmission !== false, orders: DEFAULT_TRANSPORT_ORDERS, retainDirections: true,
  });
  const sameCoarseDims = coarseH.grid.nx === coarseR.grid.nx && coarseH.grid.ny === coarseR.grid.ny && coarseH.grid.nz === coarseR.grid.nz
    && coarseH.grid.cell === coarseR.grid.cell;
  let vox: Record<string, unknown> = { sameCoarseDims };
  if (sameCoarseDims) {
    const cells = coarseH.grid.nx * coarseH.grid.ny * coarseH.grid.nz;
    let l1 = 0, sumH = 0, maxAbs = 0, l1u = 0, sumU = 0, maxU = 0, l1k = 0, sumK = 0;
    for (let i = 0; i < cells; i++) {
      for (let c = 0; c < 3; c++) {
        const hv = solveH.indirectMean[i * 3 + c] as number;
        const rv = solveR.indirectMean[i * 3 + c] as number;
        l1 += Math.abs(hv - rv); sumH += Math.abs(hv); maxAbs = Math.max(maxAbs, Math.abs(hv - rv));
        const hu = solveH.uncollidedMean[i * 3 + c] as number;
        const ru = solveR.uncollidedMean[i * 3 + c] as number;
        l1u += Math.abs(hu - ru); sumU += Math.abs(hu); maxU = Math.max(maxU, Math.abs(hu - ru));
        const hk = coarseH.kappa[i] as number;
        const rk = coarseR.kappa[i] as number;
        l1k += Math.abs(hk - rk); sumK += Math.abs(hk);
      }
    }
    vox = {
      sameCoarseDims,
      coarseGridHarness: coarseH.grid, coarseGridRuntime: coarseR.grid,
      indirectRelL1: sumH > 0 ? l1 / sumH : null, indirectMaxAbsDiff: maxAbs, indirectSumAbsHarness: sumH,
      uncollidedRelL1: sumU > 0 ? l1u / sumU : null, uncollidedMaxAbsDiff: maxU,
      coarseKappaRelL1: sumK > 0 ? l1k / sumK : null,
      harnessIndirectMeanY: solveH.stats.indirectMeanY, runtimeIndirectMeanY: solveR.stats.indirectMeanY,
      harnessUncollidedMeanY: solveH.orderStats[0]?.meanRadiance,
      ordersHarness: solveH.orderStats.map((s: any) => s.meanRadiance),
      ordersRuntime: solveR.orderStats.map((s: any) => s.meanRadiance),
      energyHarnessCpu: solveH.energy, energyRuntimeCpu: solveR.energy,
    };
  }

  // Cluster assignment identity: world-dot vs frame-dot on deterministic samples.
  // HDRLoader.parse yields no image in node, so decode Radiance RGBE here
  // directly (global exponent scale cancels in the sampler CDF; the browser
  // half-float quantisation can only flip borderline texel picks, while the
  // world-vs-frame assignment identity itself is exact rotation algebra).
  let clusterIdentity: Record<string, unknown> = { error: "hdri decode unavailable" };
  try {
    const hdrSrc = "/Volumes/files/src/openclinxr/.claude/worktrees/hair-r5/apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr";
    const hdrBuf = readFileSync(hdrSrc);
    const decodeRgbe = (buf: Buffer): { rgb: Float32Array; width: number; height: number } => {
      let pos = 0;
      const line = (): string => {
        let end = pos;
        while (buf[end] !== 10) end++;
        const s = buf.subarray(pos, end).toString("ascii");
        pos = end + 1;
        return s;
      };
      let l = line();
      if (!l.startsWith("#?")) throw new Error("bad HDR magic");
      while (true) { l = line(); if (l === "") break; }
      const res = line().split(/\s+/);
      if (res[0] !== "-Y" || res[2] !== "+X") throw new Error(`unsupported HDR orientation ${res.join(" ")}`);
      const height = Number(res[1]);
      const width = Number(res[3]);
      const scan = new Uint8Array(width * height * 4);
      const chanList: Uint8Array[] = [new Uint8Array(width), new Uint8Array(width), new Uint8Array(width), new Uint8Array(width)];
      for (let y = 0; y < height; y++) {
        const b0 = buf[pos], b1 = buf[pos + 1];
        if (width >= 8 && width <= 32767 && b0 === 2 && b1 === 2 && (buf[pos + 2] as number) < 128) {
          pos += 4;
          for (let ch = 0; ch < 4; ch++) {
            const chan = chanList[ch] as Uint8Array;
            let x = 0;
            while (x < width) {
              const count = buf[pos++] as number;
              if (count > 128) {
                const v = buf[pos++] as number;
                const n = count - 128;
                chan.fill(v, x, x + n);
                x += n;
              } else {
                for (let k = 0; k < count; k++) chan[x++] = buf[pos++] as number;
              }
            }
          }
          for (let x = 0; x < width; x++) {
            const o = (y * width + x) * 4;
            scan[o] = chanList[0]![x] as number; scan[o + 1] = chanList[1]![x] as number;
            scan[o + 2] = chanList[2]![x] as number; scan[o + 3] = chanList[3]![x] as number;
          }
        } else {
          for (let x = 0; x < width; x++) {
            const o = (y * width + x) * 4;
            scan[o] = buf[pos++] as number; scan[o + 1] = buf[pos++] as number;
            scan[o + 2] = buf[pos++] as number; scan[o + 3] = buf[pos++] as number;
          }
        }
      }
      const rgb = new Float32Array(width * height * 3);
      for (let i = 0; i < width * height; i++) {
        const e = scan[i * 4 + 3] as number;
        const f = e > 0 ? Math.pow(2, e - 136) : 0;
        rgb[i * 3] = ((scan[i * 4] as number) + 0.5) * f;
        rgb[i * 3 + 1] = ((scan[i * 4 + 1] as number) + 0.5) * f;
        rgb[i * 3 + 2] = ((scan[i * 4 + 2] as number) + 0.5) * f;
      }
      return { rgb, width, height };
    };
    const img = decodeRgbe(hdrBuf);
    const samples = hdriMod.buildEnvDirectionSamples(img.rgb, img.width, img.height, 1024, 4, { seed: 0 });
    const clusterW: V3[] = ah.visibilityClusters.dirs;
    const clusterF: V3[] = clusterW.map((d: V3) => {
      const f = transformWorldDirToFrame(frame, d);
      const l = Math.hypot(f[0], f[1], f[2]);
      return [f[0] / l, f[1] / l, f[2] / l] as V3;
    });
    let agree = 0;
    const assignmentsW: number[] = [];
    const assignmentsF: number[] = [];
    for (let s = 0; s < samples.count; s++) {
      const dw: V3 = [samples.dirs[s * 3] as number, samples.dirs[s * 3 + 1] as number, samples.dirs[s * 3 + 2] as number];
      const df = transformWorldDirToFrame(frame, dw);
      const dl = Math.hypot(df[0], df[1], df[2]) || 1;
      const dfn: V3 = [df[0] / dl, df[1] / dl, df[2] / dl];
      let bw = 0, bf = 0, sw = -Infinity, sf = -Infinity;
      for (let ci = 0; ci < 4; ci++) {
        const cw = clusterW[ci] as V3;
        const cf = clusterF[ci] as V3;
        const vw = dw[0] * cw[0] + dw[1] * cw[1] + dw[2] * cw[2];
        const vf = dfn[0] * cf[0] + dfn[1] * cf[1] + dfn[2] * cf[2];
        if (vw > sw) { sw = vw; bw = ci; }
        if (vf > sf) { sf = vf; bf = ci; }
      }
      assignmentsW.push(bw); assignmentsF.push(bf);
      if (bw === bf) agree++;
    }
    clusterIdentity = {
      count: samples.count, agree, disagree: samples.count - agree,
      identical: agree === samples.count,
      clusterDirsWorld: clusterW, clusterDirsFrame: clusterF,
      frameSignatureHarnessReadbackMatches: ah.transportFrame.signature === frame.signature,
      frameSignatureRuntimeMatches: sd.transportFrame.signature === frame.signature,
    };
  } catch (e: any) {
    clusterIdentity = { error: String(e?.message ?? e) };
  }

  (result as any)[slug] = {
    boundary: { perAxis: bndPerAxis, maxAbsDiff: bndMaxAbs },
    injected: { harness: injH, runtime: injR, relDiffPerChannel: injRel, maxRelDiff: Math.max(...injRel) },
    energyImbalanceRel: { harness: imbH, runtime: imbR, maxHarness: Math.max(...imbH), maxRuntime: Math.max(...imbR) },
    browserFields: {
      harnessGrid: ah.transport.grid, harnessIndirectMeanY: ah.transport.indirectMeanY,
      runtimeIndirectGrid: sd.indirectGrid, runtimeIndirectMeanY: sd.indirectMeanY,
      harnessOrders: ah.transport.orderStats, runtimeAlbedo: sd.transportAlbedo,
      harnessAlbedo: ah.transport.albedo,
    },
    cpuVoxelwise: vox,
    clusterAssignmentIdentity: clusterIdentity,
  };
  console.log(slug, "boundaryMaxAbsDiff", bndMaxAbs.toExponential(3),
    "injectedMaxRel", Math.max(...injRel).toExponential(3),
    "cpuIndirectRelL1", (vox as any).indirectRelL1?.toExponential?.(3),
    "clusterIdentical", (clusterIdentity as any).identical);
}
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
console.log("WROTE", OUT);
