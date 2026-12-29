import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));

describe("mouth registry public surface", () => {
  it('public-api.json "." lists exactly the reviewed surface', () => {
    const api = JSON.parse(
      readFileSync(path.join(HERE, "..", "public-api.json"), "utf8"),
    ) as { entrypoints: { ".": string[] } };
    expect([...api.entrypoints["."]].sort()).toEqual(["Problem", "Solution", "run"]);
  });
});
