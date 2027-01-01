import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { pythonStdlib } from "./references.js";

it("reads the standard library through mise when PATH starts with an older python3", () => {
  const bin = mkdtempSync(join(tmpdir(), "references-python-"));
  try {
    vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
    vi.stubEnv("MISE_ACTIVATE_AGGRESSIVE", "");
    const script = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    script("python3", "exit 1");
    script("mise", '[ "$MISE_ACTIVATE_AGGRESSIVE $1 $2 $3 $4" = "1 exec -- python3 -c" ] && printf "sys\\nos\\n"');
    expect(pythonStdlib()).toEqual(["sys", "os"]);
    script("mise", "exit 2");
    expect(() => pythonStdlib()).toThrow();
    rmSync(join(bin, "mise"));
    script("python3", 'printf "sys\\n"');
    expect(pythonStdlib()).toEqual(["sys"]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(bin, { recursive: true, force: true });
  }
});
