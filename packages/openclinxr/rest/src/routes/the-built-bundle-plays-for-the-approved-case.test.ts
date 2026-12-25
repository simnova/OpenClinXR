/**
 * F4 — an approved authored case plays its own built bundle, and only it.
 *
 * Known-good (point 1 inventory): authored play today resolves shipped cast
 * pool GLBs by role, the shipped strand-hair index, and the shipped
 * environmentId room table; the G1 bundle file is never read at play time.
 * Broken links (F4): a missing/damaged/stale bundle must refuse learners in
 * plain words naming "Build the patient and room"; files serve through fixed
 * slots checked against recorded hashes; approval pins the bundle identity.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import type { Scenario } from "@openclinxr/shared-schemas";
import { afterEach, describe, expect, it } from "vitest";
import { ApiApplication } from "../api-application.js";
import type { ApiPersistenceSink, ApiScenarioReviewDecisionRecord } from "../api-types.js";
import { authoredScenarioContentIdentity } from "../scenario-review-promotion.js";
import { registerBuiltBundleRoutes } from "./built-bundle-routes.js";

const CASE_ID = "f4_built_case_v1";
const ACTOR_ID = "patient_f4_v1";
const SENTINELS = ["SENTINELHIDDENFACT", "SENTINELRECIPEPICK", "SENTINELDRAFT"];

function sha(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function approvedScenario(): Scenario {
  const base = structuredClone(edChestPainScenario) as unknown as Record<string, unknown>;
  return {
    ...base,
    scenarioId: CASE_ID,
    version: 1,
    title: "F4 built case",
    status: "approved",
    review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
    actors: [
      {
        actorId: ACTOR_ID,
        role: "patient",
        displayName: "F4 Patient",
        openingUtterance: "I feel unwell today.",
        hiddenFacts: [`${SENTINELS[0]} fact`],
        phenotype: { age: 41, gender_presentation: "adult_female" },
      },
    ],
    environment: { environmentId: "ob_triage_room_v1", name: "OB triage", description: "Room" },
    equipment: [],
    factoryRecipe: {
      version: 1,
      picks: [{ targetId: ACTOR_ID, stepId: "strand_hair", param: "style-id", value: SENTINELS[1] }],
    },
  } as unknown as Scenario;
}

type Fixture = {
  runsDir: string;
  caseDir: string;
  personPath: string;
  bundlePath: string;
  writeBundle: (personBytes: string) => { bundleIdentityInputs: Record<string, string> };
};

function lodManifest(personSha: string): Record<string, unknown> {
  const tier = (id: string, s: string) => ({ url: `tiers/${id}.glb`, triangles: 1, mode: "test", bytes: 5, sha256: s });
  return {
    schemaVersion: 1,
    source: { file: "person.glb", bytes: 6, sha256: personSha },
    anatomyProfile: null,
    tiers: {
      room: tier("room", sha("ROOMTIER")),
      approach: tier("approach", sha("APPROACHTIER")),
      full: tier("full", personSha),
    },
    regions: {},
    unavailableRegions: [],
    roomSatisfiedRegions: [],
    initialTier: "room",
    inspectionFallbackTier: "full",
  };
}

function makeFixture(scenario: Scenario): Fixture {
  const runsDir = mkdtempSync(join(tmpdir(), "f4-runs-"));
  const caseDir = join(runsDir, CASE_ID);
  const stemDir = join(caseDir, `${CASE_ID}__v1__${ACTOR_ID}`);
  const personPath = join(stemDir, "eye", "person.glb");
  const lodDir = join(stemDir, "lod", "catalog");
  const hairDir = join(stemDir, "hair");
  const roomDir = join(caseDir, "room");
  for (const dir of [join(stemDir, "eye"), join(lodDir, "tiers"), hairDir, roomDir]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(lodDir, "tiers", "room.glb"), "ROOMTIER");
  writeFileSync(join(lodDir, "tiers", "approach.glb"), "APPROACHTIER");
  writeFileSync(join(hairDir, "hair.cxrhair"), "GROOMBYTES");
  writeFileSync(
    join(hairDir, "strand-hair.json"),
    JSON.stringify({ "person.glb": { file: "hair.cxrhair", color: "#111111", headBone: "head", headLocalToBone: Array(16).fill(0) } }),
  );
  writeFileSync(join(hairDir, "manifest.json"), JSON.stringify({ note: SENTINELS[2] }));
  writeFileSync(join(roomDir, "room.glb"), "ROOMGLB");
  writeFileSync(join(roomDir, "room.rig.json"), JSON.stringify({ schemaVersion: "openclinxr.lighting-rig.v1" }));
  writeFileSync(join(roomDir, "room.report.json"), JSON.stringify({ ok: true }));

  const identity = authoredScenarioContentIdentity(scenario);
  const writeBundle = (personBytes: string) => {
    writeFileSync(personPath, personBytes);
    writeFileSync(join(lodDir, "tiers", "full.glb"), personBytes);
    const personSha = sha(personBytes);
    writeFileSync(join(lodDir, "manifest.json"), JSON.stringify(lodManifest(personSha)));
    const hashes: Record<string, string> = {};
    const hashFile = (p: string) => {
      hashes[p] = sha(readFileSync(p));
    };
    hashFile(personPath);
    hashFile(join(lodDir, "manifest.json"));
    hashFile(join(hairDir, "hair.cxrhair"));
    hashFile(join(hairDir, "strand-hair.json"));
    hashFile(join(hairDir, "manifest.json"));
    const roomHashes: Record<string, string> = {};
    for (const name of ["room.glb", "room.rig.json", "room.report.json"]) {
      const p = join(roomDir, name);
      roomHashes[p] = sha(readFileSync(p));
    }
    const bundle = {
      caseId: CASE_ID,
      version: 1,
      identity,
      recipeIdentity: identity,
      actors: [
        {
          actorId: ACTOR_ID,
          glb: personPath,
          lod: join(lodDir, "manifest.json"),
          hair: {
            groom: join(hairDir, "hair.cxrhair"),
            manifest: join(hairDir, "manifest.json"),
            index: join(hairDir, "strand-hair.json"),
          },
          hashes,
        },
      ],
      room: {
        workdir: roomDir,
        glb: join(roomDir, "room.glb"),
        rig: join(roomDir, "room.rig.json"),
        report: join(roomDir, "room.report.json"),
        hashes: roomHashes,
      },
      runId: "run_f4_test",
      builtAt: "2026-12-25T00:00:00.000Z",
    };
    const bundlePath = join(caseDir, "bundle-v1.json");
    writeFileSync(bundlePath, JSON.stringify(bundle, null, 2));
    return { bundleIdentityInputs: { ...hashes, ...roomHashes } };
  };
  writeBundle("PERSONBYTES");
  return { runsDir, caseDir, personPath, bundlePath: join(caseDir, "bundle-v1.json"), writeBundle };
}

function makeApp(scenario: Scenario, runsDir: string, decisions: ApiScenarioReviewDecisionRecord[] = []) {
  const persistence: ApiPersistenceSink = {
    listAuthoredScenarios: () => [scenario],
    getAuthoredScenario: (id) => (id === scenario.scenarioId ? scenario : undefined),
    listScenarioReviewDecisions: () => decisions,
  };
  return ApiApplication.create()
    .withContext(undefined, persistence, { auth: { allowDevDefaultIdentity: true } })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerBuiltBundleRoutes(app, ctx, { runsDir });
    })
    .build().app;
}

function decision(bundleIdentity: string | undefined, scenario: Scenario): ApiScenarioReviewDecisionRecord {
  const refs = [`authoredContentIdentity:${authoredScenarioContentIdentity(scenario)}`];
  if (bundleIdentity !== undefined) refs.push(`builtBundleIdentity:${bundleIdentity}`);
  return {
    scenarioId: CASE_ID,
    version: 1,
    reviewerRole: "clinical",
    reviewerId: "faculty_f4",
    decision: "approved",
    comments: "reviewed",
    evidenceRefs: refs,
    reviewedAt: "2026-12-25T00:00:00.000Z",
  };
}

const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(decisions: ApiScenarioReviewDecisionRecord[] = []) {
  const scenario = approvedScenario();
  const fixture = makeFixture(scenario);
  cleanups.push(fixture.runsDir);
  return { scenario, fixture, app: makeApp(scenario, fixture.runsDir, decisions) };
}

describe("F4 built bundle play (server)", () => {
  it("serves the approved case's own bundle through fixed slots, hash-checked, with no sentinels or absolute paths", async () => {
    const { app, scenario } = setup();
    void scenario;
    const res = await app.request(`/scenarios/${CASE_ID}/built-bundle`);
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const sentinel of SENTINELS) expect(text).not.toContain(sentinel);
    expect(text).not.toContain("Volumes/files");
    expect(text).not.toContain("recipe");
    const body = JSON.parse(text) as {
      play: string;
      bundleIdentity: string;
      actors: Array<{ actorId: string; glb: string; lodCatalog: string; hairIndex: string; hairGroom: string }>;
      room: { glb: string; rig: string };
      equipment: unknown[];
    };
    expect(body.play).toBe("built");
    expect(body.bundleIdentity).toMatch(/^[a-f0-9]{64}$/);
    expect(body.actors[0]?.actorId).toBe(ACTOR_ID);
    expect(body.equipment).toEqual([]);

    const glb = await app.request(body.actors[0]!.glb.replace(/^\/scenarios/, "/scenarios"));
    expect(glb.status).toBe(200);
    expect(await glb.text()).toBe("PERSONBYTES");

    const catalog = await app.request(body.actors[0]!.lodCatalog);
    expect(catalog.status).toBe(200);
    const catalogBody = (await catalog.json()) as { tiers: Record<string, { url: string }> };
    expect(catalogBody.tiers["room"]?.url).toBe("tiers/room.glb");
    const roomTier = await app.request(new URL(catalogBody.tiers["room"]!.url, `http://localhost${body.actors[0]!.lodCatalog}`).pathname);
    expect(roomTier.status).toBe(200);
    expect(await roomTier.text()).toBe("ROOMTIER");

    const room = await app.request(body.room.glb);
    expect(room.status).toBe(200);
    expect(await room.text()).toBe("ROOMGLB");
  });

  it("refuses traversal and absolute paths without reaching the file system", async () => {
    const { app } = setup();
    for (const slot of ["../bundle-v1.json", "..%2fbundle-v1.json", "%2e%2e%2fbundle-v1.json", "../../etc/passwd"]) {
      const res = await app.request(`/scenarios/${CASE_ID}/built-bundle/files/${slot}`);
      expect(res.status, slot).toBe(404);
      expect(await res.text()).not.toContain("PERSONBYTES");
    }
    const absolute = await app.request(`/scenarios/${CASE_ID}/built-bundle/files/${encodeURIComponent("/etc/passwd")}`);
    expect(absolute.status).toBe(404);
    const unknown = await app.request(`/scenarios/${CASE_ID}/built-bundle/files/a9glb`);
    expect(unknown.status).toBe(404);
  });

  it("missing bundle refuses learners in plain words; faculty preview shows the message", async () => {
    const { app, fixture } = setup();
    rmSync(fixture.bundlePath);
    const learner = await app.request(`/scenarios/${CASE_ID}/built-bundle`);
    expect(learner.status).toBe(409);
    const learnerBody = (await learner.json()) as { error: string; reason: string };
    expect(learnerBody.reason).toBe("missing_bundle");
    expect(learnerBody.error).toContain("Build the patient and room");

    const preview = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`);
    expect(preview.status).toBe(200);
    const previewBody = (await preview.json()) as { play: string; message: string };
    expect(previewBody.play).toBe("refused_preview");
    expect(previewBody.message).toContain("Build the patient and room");
  });

  it("damaged file refuses learners; preview names the damage without serving the bad bytes", async () => {
    const { app, fixture } = setup();
    writeFileSync(fixture.personPath, "CORRUPTED!");
    const learner = await app.request(`/scenarios/${CASE_ID}/built-bundle`);
    expect(learner.status).toBe(409);
    const learnerBody = (await learner.json()) as { error: string; reason: string };
    expect(learnerBody.reason).toBe("damaged_bundle");
    expect(learnerBody.error).toContain("Build the patient and room");

    const preview = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`);
    expect(preview.status).toBe(200);
    const previewBody = (await preview.json()) as { play: string; message: string; actors: Array<{ glb?: string }> };
    expect(previewBody.play).toBe("refused_preview");
    expect(previewBody.message).toContain("Build the patient and room");
    expect(previewBody.actors[0]?.glb).toBeUndefined();
  });

  it("a restored file plays again on the same app (refusals are not cached)", async () => {
    const { app, fixture } = setup();
    writeFileSync(fixture.personPath, "CORRUPTED!");
    const bad = await app.request(`/scenarios/${CASE_ID}/built-bundle`);
    expect(bad.status).toBe(409);
    fixture.writeBundle("PERSONBYTES");
    const good = await app.request(`/scenarios/${CASE_ID}/built-bundle`);
    expect(good.status).toBe(200);
  });

  it("a case changed after the build is stale and refuses learners", async () => {
    const { fixture } = setup();
    const changed = { ...approvedScenario(), title: "Changed after build" } as Scenario;
    const app = makeApp(changed, fixture.runsDir);
    const res = await app.request(`/scenarios/${CASE_ID}/built-bundle`);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { reason: string; error: string };
    expect(body.reason).toBe("stale_bundle");
    expect(body.error).toContain("Build the patient and room");
  });

  it("approval pins the bundle identity: a mismatched pin reads older than the picture; a matched pin keeps playing the approved bundle after a rebuild", async () => {
    const { scenario, fixture } = setup();
    const first = await makeApp(scenario, fixture.runsDir).request(`/scenarios/${CASE_ID}/built-bundle`);
    const firstBody = (await first.json()) as { bundleIdentity: string; actors: Array<{ glb: string }> };
    const pinned = firstBody.bundleIdentity;

    const wrongPinApp = makeApp(scenario, fixture.runsDir, [decision("0".repeat(64), scenario)]);
    const wrong = await wrongPinApp.request(`/scenarios/${CASE_ID}/built-bundle`);
    expect(wrong.status).toBe(409);
    const wrongBody = (await wrong.json()) as { reason: string; error: string };
    expect(wrongBody.reason).toBe("stale_approval");
    expect(wrongBody.error).toContain("older than the picture, review again");

    const pinnedApp = makeApp(scenario, fixture.runsDir, [decision(pinned, scenario)]);
    const okRes = await pinnedApp.request(`/scenarios/${CASE_ID}/built-bundle`);
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { bundleIdentity: string; actors: Array<{ glb: string }> };
    expect(okBody.bundleIdentity).toBe(pinned);
    expect(existsSync(join(fixture.caseDir, "approved-bundle", pinned, "bundle-v1.json"))).toBe(true);

    // Rebuild with other output: person bytes (and the bundle hashes) change.
    fixture.writeBundle("OTHERPERSON");
    const after = await pinnedApp.request(`/scenarios/${CASE_ID}/built-bundle`);
    expect(after.status).toBe(200);
    const afterBody = (await after.json()) as { bundleIdentity: string; actors: Array<{ glb: string }> };
    expect(afterBody.bundleIdentity).toBe(pinned);
    const glb = await pinnedApp.request(afterBody.actors[0]!.glb);
    expect(await glb.text()).toBe("PERSONBYTES");
  });

  it("a pinned bundle whose files are damaged refuses as damaged, not stale approval", async () => {
    const { scenario, fixture } = setup();
    const first = await makeApp(scenario, fixture.runsDir).request(`/scenarios/${CASE_ID}/built-bundle`);
    const pinned = ((await first.json()) as { bundleIdentity: string }).bundleIdentity;
    const app = makeApp(scenario, fixture.runsDir, [decision(pinned, scenario)]);
    await app.request(`/scenarios/${CASE_ID}/built-bundle`); // snapshots the approved bundle
    writeFileSync(fixture.personPath, "CORRUPTED!");
    // Damage the pinned copy too (the working rebuild overwrote the original path).
    const pinnedPerson = join(fixture.caseDir, "approved-bundle", pinned, `${CASE_ID}__v1__${ACTOR_ID}`, "eye", "person.glb");
    writeFileSync(pinnedPerson, "CORRUPTED!");
    const res = await app.request(`/scenarios/${CASE_ID}/built-bundle`);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { reason: string };
    expect(body.reason).toBe("damaged_bundle");
  });

  it("a shipped bank case reports shipped play with no bundle urls", async () => {
    const scenario = approvedScenario();
    const fixture = makeFixture(scenario);
    cleanups.push(fixture.runsDir);
    const app = makeApp(scenario, fixture.runsDir);
    const res = await app.request("/scenarios/ed_chest_pain_priority_v1/built-bundle");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { play: string };
    expect(body.play).toBe("shipped");
  });

  it("an unapproved authored case is not_approved, never a shipped stand-in", async () => {
    const draft = { ...approvedScenario(), status: "draft" } as unknown as Scenario;
    const fixture = makeFixture(approvedScenario());
    cleanups.push(fixture.runsDir);
    const app = makeApp(draft, fixture.runsDir);
    const res = await app.request(`/scenarios/${CASE_ID}/built-bundle`);
    expect(res.status).toBe(404);
    const body = (await res.json()) as { reason: string };
    expect(body.reason).toBe("not_approved");
  });
});
