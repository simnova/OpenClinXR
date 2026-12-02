import fs from 'node:fs';

const file = process.argv[2];
const source = fs.readFileSync(file, 'utf8');
const anchor = "  result.requestStatus = result.attempts.length ? result.attempts[result.attempts.length - 1].requestStatus : null;";
if (source.split(anchor).length !== 2) throw new Error('bank optical CDP anchor drift');

// Existing scored timing is fetched first. During this separate witness
// each evaluation returns only the pending bit or the compact pixel receipt.
const witness = `
  const arm = await ev('window.__q72?.armTexBankOptical?.() ?? null');
  result.texBankOptical = { arm, witness: null };
  if (arm?.ok) {
    const deadline = Date.now() + 6000;
    do {
      await nap(250);
      result.texBankOptical.witness = await ev('window.__q72?.texBankOpticalSummary?.() ?? null');
    } while (!result.texBankOptical.witness?.done && Date.now() < deadline);
  }
`;
fs.writeFileSync(file, source.replace(anchor, anchor + witness));
