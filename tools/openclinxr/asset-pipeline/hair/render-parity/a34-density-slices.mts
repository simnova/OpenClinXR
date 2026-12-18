// A34 sheet-4 evidence: dump physical transport-frame density slices
// (float32 binary + meta) for both consumers/actors so the sheet maker can
// render identical centre slices of the harness and runtime fields.
// Usage: tsx a34-density-slices.mts <storeRoot> <r27Dir> <outDir> <repoRoot>
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const STORE = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const DIR27 = process.argv[3] ?? path.join(STORE, "r27");
const OUT = process.argv[4] ?? path.join(STORE, "r34/density-slices");
const ROOT = process.argv[5] ?? process.cwd();
const dist = (p: string): string => path.join(ROOT, "packages/openclinxr/xr-scene/dist", p);
const fileMod: any = await import(dist("strand-hair/strand-hair-file.js"));
const odMod: any = await import(dist("strand-hair/hair-optical-depth.js"));
const canMod: any = await import(dist("parity/parity-canonical.js"));
const frameMod: any = await import(dist("strand-hair/hair-transport-frame.js"));
const { parseStrandHair, bakeHairOcclusion } = fileMod;
const { buildConservativeDensity } = odMod;
const { parseCanonicalHair } = canMod;
const { transportFrameFromMatrix4, transformWorldPointToFrame } = frameMod;

mkdirSync(OUT, { recursive: true });
const meta: Record<string, unknown> = {};
for (const slug of ["nurse", "robert"] as const) {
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
  const writeField = (who: string, kappa: Float32Array, grid: { nx: number; ny: number; nz: number; cell: number; min: number[] }): void => {
    const f = path.join(OUT, `${slug}-${who}.f32bin`);
    writeFileSync(f, Buffer.from(kappa.buffer, kappa.byteOffset, kappa.byteLength));
    meta[`${slug}-${who}`] = { file: f, grid };
  };
  writeField("harness", kappaH, fieldH.grid);
  writeField("runtime", occ.densityRaw, { nx: occ.densityNx, ny: occ.densityNy, nz: occ.densityNz, cell: occ.densityCell, min: occ.densityMin as unknown as number[] });
  console.log(slug, "wrote", fieldH.grid, occ.densityNx, occ.densityNy, occ.densityNz);
}
writeFileSync(path.join(OUT, "meta.json"), JSON.stringify(meta, null, 1) + "\n");
console.log("WROTE", OUT);
