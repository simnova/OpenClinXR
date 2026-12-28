import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pediatricAsthmaScenario } from "@openclinxr/scenario-fixtures/pediatric-asthma";
import type { Scenario } from "@openclinxr/shared-schemas";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ApiApplication } from "../api-application.js";
import { registerFacultyCompileLockRoutes } from "./faculty-compile-lock-routes.js";
import { registerWorldCompileRoutes } from "./world-compile-routes.js";

const EVIDENCE = "encounter-materialization-evidence-peds-asthma-parent-anxiety-2026-05-28.json";
const scenarioId = pediatricAsthmaScenario.scenarioId;
const NODE = "actor:patient_maya_johnson_v1:wardrobe";
const root = mkdtempSync(path.join(tmpdir(), "outdated-locks-"));

/** A workspace with the real evidence file and a planner that records what it was given. */
function writeWorkspace(): void {
  mkdirSync(path.join(root, "docs", "openclinxr"), { recursive: true });
  cpSync(path.resolve(import.meta.dirname, "../../../../../docs/openclinxr", EVIDENCE), path.join(root, "docs", "openclinxr", EVIDENCE));
  const planner = path.join(root, "tools", "openclinxr", "factory");
  mkdirSync(planner, { recursive: true });
  writeFileSync(path.join(root, "package.json"), "{\"type\":\"module\"}");
  writeFileSync(
    path.join(planner, "encounter-materialization-compile.js"),
    "export const compileEncounterMaterialization = async (o) => ({ report: { compileNodes: [] }, compileVersion: 7, skippedBakers: (o.facultyLocks ?? []).map((l) => l.nodeId) });",
  );
}

let current: Scenario;

function app() {
  const persistence = { getAuthoredScenario: () => current };
  return ApiApplication.create()
    .withContext(undefined, persistence)
    .withCoreMiddleware()
    .withRoutes((routes, ctx) => {
      registerFacultyCompileLockRoutes(routes, ctx, () => root);
      registerWorldCompileRoutes(routes, { repoRoot: () => root, persistence });
    })
    .build().app;
}

async function post(route: string, body: object) {
  const response = await app().request(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const lock = (locked: boolean, extra: object = {}) =>
  post("/internal/faculty-compile-locks", { scenarioId, nodeId: NODE, locked, ...extra });
const compile = (extra: object = {}) => post("/internal/world-compile", { scenarioId, ...extra });

describe("outdated faculty locks stop a world compile", () => {
  beforeEach(() => {
    rmSync(path.join(root, ".openclinxr"), { recursive: true, force: true });
    writeWorkspace();
    current = pediatricAsthmaScenario;
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("plans while the case is the one the item was locked against", async () => {
    expect((await lock(true)).status).toBe(200);
    expect(await compile()).toMatchObject({ status: 200, body: { compileVersion: 7 } });
  });

  it("refuses once the case has changed, names the item, and plans again after it is locked again", async () => {
    await lock(true);
    current = { ...pediatricAsthmaScenario, title: "Changed after the lock" };
    expect(await compile()).toMatchObject({
      status: 409,
      body: { error: "outdated_faculty_locks", outdatedLocks: [NODE], reason: expect.stringContaining("patient_maya_johnson_v1") },
    });

    await lock(false);
    expect((await compile()).status).toBe(200);
    await lock(true);
    expect((await compile()).status).toBe(200);
  });

  it("does not take a changed override as a new review of the case", async () => {
    await lock(true);
    current = { ...pediatricAsthmaScenario, title: "Changed after the lock" };
    await lock(true, { overridePath: "/clothing_style", overrideValue: "gown" });
    expect((await compile()).status).toBe(409);
  });

  it("refuses a lock saved before the case version was recorded", async () => {
    const dir = path.join(root, ".openclinxr", "compile-locks");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${scenarioId}.json`), JSON.stringify({ scenarioId, locks: [{ nodeId: NODE, locked: true }] }));
    expect((await compile()).status).toBe(409);
  });

  it("takes setting the lock again as a new review, even when the page did not know it was locked", async () => {
    await lock(true);
    current = { ...pediatricAsthmaScenario, title: "Changed after the lock" };
    await lock(true, { reviewed: true });
    expect((await compile()).status).toBe(200);
  });

  it("does not take a lock from the compile request itself", async () => {
    expect(await compile({ facultyLocks: [{ nodeId: NODE, locked: true }] })).toMatchObject({
      status: 200,
      body: { skippedBakers: [] },
    });
  });
});
