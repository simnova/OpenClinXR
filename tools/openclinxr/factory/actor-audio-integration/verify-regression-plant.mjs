import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const source = readFileSync(new URL("../../../../apps/ui-xr/tests/ordinary-turn-and-cue-authority.test.ts", import.meta.url), "utf8");
const expected = "25db66a6966d75baa015b29b2ac7671862529cd683089ae5139e41d1c441b912";
if (createHash("sha256").update(source.replaceAll("it.fails(", "it(")).digest("hex") !== expected) throw new Error("factory-regression-assertions-changed");
if (process.argv.includes("--fixed") && source.includes("it.fails(")) throw new Error("factory-regression-not-fixed");
console.log("factory ordinary-turn and cue-authority assertions intact");
