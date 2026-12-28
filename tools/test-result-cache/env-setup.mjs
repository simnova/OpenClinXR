// IS-89 env setup (runs in each worker before the test file).
//
// Records environment keys the test itself WRITES through vi.stubEnv /
// vi.unstubAllEnvs, which call Object.defineProperty(process.env, key, ...).
// A stubbed key's value inside the test is chosen by the test, but the value
// restored afterwards is the ambient one, so a stubbed key is declared as an
// input of the file.
//
// Reads are NOT traced here: replacing process.env with a Proxy breaks
// vi.stubEnv ("'process.env' only accepts a configurable, writable, and
// enumerable data descriptor"), measured on rest actor-movement-routes and
// the-built-bundle-plays tests. Reads are declared statically instead: every
// environment variable named in the file's loaded modules (run.mjs).
import fs from "node:fs";
import path from "node:path";
import { afterAll } from "vitest";

const OUT = process.env.IS89_TRACE_DIR;
const stubbed = new Set();
const realEnv = process.env;
const origDefine = Object.defineProperty;
Object.defineProperty = function (obj, key, desc) {
  try {
    if (obj === realEnv && typeof key === "string") stubbed.add(key);
  } catch {}
  return origDefine.call(this, obj, key, desc);
};
const origDelete = Reflect.deleteProperty;

const dump = () => {
  if (!OUT) return;
  try {
    const payload = {
      pid: process.pid,
      workerFilepath: globalThis.__vitest_worker__?.filepath ?? null,
      stubbed: [...stubbed].sort(),
    };
    const tmp = path.join(OUT, `env-${process.pid}.json.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(payload));
    fs.renameSync(tmp, path.join(OUT, `env-${process.pid}.json`));
  } catch {}
};
setInterval(dump, 500).unref();
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => { dump(); process.exit(0); });
process.on("exit", dump);
afterAll(dump);
void origDelete;
