// A33 B1 slab probe: mirrored five-cell slabs along all six signed axes
// (kappa=100/m, h=0.01m, tau=1, one unit boundary, albedo 0, orders 0).
// Usage: tsx a33-slab-probe.mts <outJson> <repoRoot>
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
const OUT = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r33/slab-probe.json";
const ROOT = process.argv[3] ?? process.cwd();
const mod: any = await import(path.join(ROOT, "packages/openclinxr/xr-scene/dist/strand-hair/hair-multiple-scattering.js"));
const { solveMultipleScattering } = mod;
const AXES = ["+X", "-X", "+Y", "-Y", "+Z", "-Z"];
const result: Record<string, unknown> = { kappaPerM: 100, hM: 0.01, tau: 1, axes: {} };
let globalMaxErr = 0;
for (let litDir = 0; litDir < 6; litDir++) {
  const axis = Math.floor(litDir / 2);
  const dims: [number, number, number] = [1, 1, 1]; dims[axis] = 5;
  const grid = { min: [0, 0, 0], cell: 0.01, nx: dims[0], ny: dims[1], nz: dims[2] };
  const kappa = new Float32Array(5).fill(100);
  const boundary: [number, number, number][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
  (boundary[litDir] as number[])[0] = 1; (boundary[litDir] as number[])[1] = 1; (boundary[litDir] as number[])[2] = 1;
  const f = solveMultipleScattering({ densityKappa: kappa, grid, boundaryRadianceAxes: boundary, albedo: [0, 0, 0], orders: 0, retainDirections: true });
  const cells: Record<string, unknown>[] = [];
  let maxErr = 0;
  for (let j = 0; j < 5; j++) {
    // j counted from illuminated face; coord along axis:
    const coord = litDir % 2 === 0 ? 4 - j : j;
    const idx = coord * 3;
    const dirMean = Math.exp(-j) * (1 - Math.exp(-1));
    const sixMean = dirMean / 6;
    const measured = f.uncollidedMean[idx] as number;
    const exitMeasured = f.directionalUncollided[litDir][idx] as number;
    const err = Math.abs(measured - sixMean);
    maxErr = Math.max(maxErr, err); globalMaxErr = Math.max(globalMaxErr, err);
    cells.push({ jFromFace: j, coord, expectedDirectionalCellMean: dirMean, expectedSixDirectionMean: sixMean, measuredSixDirectionMean: measured, absErr: err, expectedExitRadiance: Math.exp(-(j + 1)), measuredExitRadiance: exitMeasured });
  }
  const inj = f.energy.injected[0] as number;
  (result.axes as Record<string, unknown>)[AXES[litDir]] = {
    cells, maxAbsErrSixMean: maxErr,
    energy: f.energy, energyImbalanceRel: Math.abs((f.energy.residual[0] as number) / inj),
  };
  console.log(AXES[litDir], "maxErr", maxErr.toExponential(2), "imbalance", (Math.abs((f.energy.residual[0] as number) / inj)).toExponential(2));
}
result["globalMaxAbsErr"] = globalMaxErr;
result["gateAbsErrMax"] = 0.00001;
result["pass"] = globalMaxErr <= 0.00001;
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
console.log("WROTE", OUT, "pass", result["pass"]);
