import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));
const ROUTE = readFileSync(join(SRC, "world-compile-routes.ts"), "utf8");

describe("the world-compile POST accepts compileNodes and infinigenPrompt", () => {
  it("(1) request body type includes compileNodes next to scenarioId", () => {
    expect(ROUTE).toMatch(/as \{ scenarioId\?: unknown; compileNodes/);
  });

  it("(2) world-compile-routes reads infinigenPrompt from the request body", () => {
    expect(ROUTE).toMatch(/body\.infinigenPrompt|infinigenPrompt\?:/);
  });

  it("(3) COUNTERWEIGHT: route still requires scenarioId", () => {
    expect(ROUTE).toMatch(/scenarioId_required/);
  });
});

describe("world-compile route wiring", () => {
  it("the moved route module invokes compileEncounterMaterialization", () => {
    expect(ROUTE.includes("compileEncounterMaterialization")).toBe(true);
  });

  it("the route hands stationPayloads to compileEncounterMaterialization", () => {
    expect(ROUTE).toMatch(/stationPayloads\s*\?\s*\{\s*stationPayloads\s*\}\s*:/);
  });
});
