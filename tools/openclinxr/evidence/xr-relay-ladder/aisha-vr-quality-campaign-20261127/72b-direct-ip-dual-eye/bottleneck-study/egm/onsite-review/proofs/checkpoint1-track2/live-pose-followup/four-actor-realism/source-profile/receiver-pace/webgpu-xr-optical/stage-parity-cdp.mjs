import fs from 'node:fs';

const file = process.argv[2];
const source = fs.readFileSync(file, 'utf8');
const anchor = "  result.requestStatus = result.attempts.length ? result.attempts[result.attempts.length - 1].requestStatus : null;";
if (source.split(anchor).length !== 2) throw new Error('GPU parity CDP anchor drift');

const witness = `
  const arm = await ev('window.__q72parityRequest?.() ?? null');
  result.wgpuParity = { arm, witness: null };
  if (arm?.ok) {
    const deadline = Date.now() + 9000;
    do {
      await nap(350);
      result.wgpuParity.witness = await ev('window.__q72parity?.() ?? null');
    } while (!result.wgpuParity.witness?.done && !result.wgpuParity.witness?.mode && Date.now() < deadline);
  }
`;
fs.writeFileSync(file, source.replace(anchor, anchor + witness));
