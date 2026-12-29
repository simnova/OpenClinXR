import { spawnSync } from 'node:child_process';
import { withComputeSlot } from '/Volumes/files/src/ocl-skin-high-more/packages/openclinxr/compute-slots/src/slots.ts';
const pool = process.argv[2];
const label = process.argv[3];
const cmd = process.argv.slice(4);
const code = await withComputeSlot(pool, { label, cwd: process.cwd() }, async () => {
  const r = spawnSync(cmd[0], cmd.slice(1), { stdio: 'inherit', shell: false });
  return r.status ?? 1;
});
process.exit(code);
