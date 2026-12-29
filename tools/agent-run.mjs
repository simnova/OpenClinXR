/**
 * Runs a Turborepo command with short output when an AI agent started it.
 *
 *   node tools/agent-run.mjs turbo run build ...
 *
 * An agent sees only failed tasks and the summary; a person sees Turborepo's normal output.
 * A flag already on the command wins. OPENCLINXR_AGENT_OUTPUT=1 or 0 decides it by hand.
 * std-env does the detection, as in Vitest, which shortens its own output.
 * Biome and Knip are left alone: Biome's summary drops line numbers, and Knip is compact already.
 */
import { spawnSync } from "node:child_process";
import { detectAgent } from "std-env";

const [command, ...args] = process.argv.slice(2);
if (command === undefined) {
  process.stderr.write("usage: node tools/agent-run.mjs <command> [args...]\n");
  process.exit(2);
}

const choice = process.env["OPENCLINXR_AGENT_OUTPUT"];
// Codex sets CODEX_CI in every shell it opens; std-env does not know that name.
const agent = choice === "1" || (choice !== "0" && Boolean(detectAgent().name || process.env["CODEX_CI"]));
if (agent) {
  // Turborepo hands everything after a bare `--` to the tasks, so its own flags go before it.
  const end = args.indexOf("--");
  const own = end === -1 ? args.length : end;
  const missing = ["--ui=stream", "--output-logs=errors-only"].filter((flag) => {
    const name = flag.split("=")[0];
    return !args.slice(0, own).some((arg) => arg === name || arg.startsWith(`${name}=`));
  });
  args.splice(own, 0, ...missing);
}

const result = spawnSync(command, args, { stdio: "inherit" });
if (result.error) {
  process.stderr.write(`${result.error.message}\n`);
  process.exit(1);
}
if (result.signal) process.kill(process.pid, result.signal);
else process.exit(result.status ?? 1);
