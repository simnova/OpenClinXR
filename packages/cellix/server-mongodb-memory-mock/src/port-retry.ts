/**
 * Retry a MongoMemoryServer startup when the port mongodb-memory-server
 * probed as free is taken before mongod binds it.
 *
 * mongodb-memory-server-core 11.1.0 picks the port in `getFreePort`
 * (`lib/util/getport/index.js`): `tryPort` does a temporary
 * `net.createServer().listen(port)`, reads the assigned port, then closes
 * the probe server -- "port found free". Only later does `MongoInstance`
 * spawn mongod with `--port <that port>`, and mongod's own bind is where
 * the race lands: another process (e.g. a parallel test worker) can take
 * the released port in between. The library's `PORTS_CACHE` only dedupes
 * probes inside one process, so it cannot stop a cross-process steal.
 * mongod then prints "address already in use", which `MongoInstance`
 * (`lib/util/MongoInstance.js`, `checkErrorInLine`) turns into
 * `Port "<port>" already in use`.
 *
 * Retry ONLY that error, with a fresh probe on every attempt, at most
 * `maxAttempts` tries in total. Every other startup error fails at once,
 * so real breakage (missing binary, bad options) is never masked or slowed
 * by retries.
 */
export async function createMongoMemoryServerWithPortRetry<T>(
  create: () => Promise<T>,
  maxAttempts = 5,
): Promise<T> {
  let lastPortError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await create();
    } catch (error) {
      if (!isPortAlreadyInUseError(error)) {
        throw error;
      }
      lastPortError = error;
    }
  }
  throw lastPortError;
}

function isPortAlreadyInUseError(error: unknown): boolean {
  return error instanceof Error && /already in use/i.test(error.message);
}
