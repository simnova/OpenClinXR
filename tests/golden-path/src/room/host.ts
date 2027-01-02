// This process owns the database and both successive API processes. IPC closes
// even if the Cucumber runner is killed without running its After hooks.
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMongoMemoryTestContext } from "@cellix/server-mongodb-memory-mock";

let closing = false;
process.on("disconnect", () => { closing = true; });
process.on("SIGTERM", () => { closing = true; });
process.on("SIGINT", () => { closing = true; });
const database = await createMongoMemoryTestContext();
let dir = "";
const messages: string[] = [];
process.on("message", (command: string) => messages.push(command));

async function serve(form?: string) {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("No local API port");
  probe.close();
  await once(probe, "close");
  const origin = `http://127.0.0.1:${address.port}`;
  const api = fork("apps/api/src/server.ts", [], {
    silent: true,
    env: {
      NODE_ENV: "test", PORT: String(address.port), OPENCLINXR_SCRIPTED_REPLIES: "1",
      OPENCLINXR_PERSISTENCE: "mongodb", MONGODB_URI: database.server.getUri(),
      OPENCLINXR_EXAM_ROOM: form ? "1" : "0", OPENCLINXR_EXAM_ROOM_EXAM_FORM_ID: form,
      OPENCLINXR_EXAM_ROOM_TRACE_DIR: dir, OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR: dir,
    },
  });
  const exited = once(api, "exit");
  let announced = false;
  let ready = false;
  api.stderr?.on("data", chunk => {
    const failure = String(chunk).match(/OpenClinXR API startup failed: [\w-]+/);
    if (failure) console.error(failure[0]);
  });
  api.stdout?.on("data", chunk => {
    if (String(chunk).includes("API listening on " + origin)) announced = true;
  });
  while (!closing && !messages.length && api.exitCode === null && !api.signalCode) {
    // The API prints its address just before the port opens, so wait until it answers.
    if (announced && !ready && (await fetch(origin + "/health").catch(() => undefined))?.ok) {
      ready = true;
      process.send?.(origin);
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  api.kill("SIGTERM");
  const timer = setTimeout(() => api.kill("SIGKILL"), 5000);
  const [code] = await exited;
  clearTimeout(timer);
  if (!closing && code !== 0) throw new Error("Hosted API exited unexpectedly");
  return messages.shift();
}

try {
  dir = await mkdtemp(join(tmpdir(), "golden-exam-"));
  const form = await serve();
  if (!closing && form) {
    await serve(form);
    if (!closing) {
      const files = (await readdir(dir)).filter(file => file.endsWith(".conversation-trace.json"));
      process.send?.(await Promise.all(files.map(file => readFile(join(dir, file), "utf8"))));
    }
  }
} finally {
  await Promise.all([database.close(), dir && rm(dir, { recursive: true, force: true })]);
  if (process.connected) process.disconnect?.();
}
