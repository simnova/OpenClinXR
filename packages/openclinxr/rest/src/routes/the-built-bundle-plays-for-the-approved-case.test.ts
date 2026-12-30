/**
 * F4+P1 — an approved authored case plays its own built bundle, and only it.
 *
 * Known-good (point 1 inventory): authored play today resolves shipped cast
 * pool GLBs by role, the shipped strand-hair index, and the shipped
 * environmentId room table; the G1 bundle file is never read at play time.
 * P1 contract: every recorded file counts (missing/corrupt any kind =>
 * learner 409); the real approval route (GraphQL submitScenarioReview)
 * records the server-resolved bundle identity and snapshots at approval;
 * no pin => no play (missing-build words when no build, older-than-the-
 * picture when a build appeared after approval); faculty preview is the
 * same `hasFacultyAccess` guard as every other faculty route (dev-default
 * admin in local mode); learner answers carry only the generic not-ready
 * message while the precise reason goes to faculty preview + server log.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { DEFAULT_DEV_AUTH_SECRET } from "@openclinxr/auth";
import { signAuthToken } from "../../test/test-auth-token.js";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import type { Scenario } from "@openclinxr/shared-schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiApplication } from "@openclinxr/rest";
import type { ApiPersistenceSink, ApiScenarioReviewDecisionRecord } from "@openclinxr/rest";
import { createBuiltActorResolver } from "@rest-lib/motion-service";
import { authoredScenarioContentIdentity } from "@openclinxr/case-approval";
import { registerAdminGraphqlRoutes } from "@openclinxr/rest";
import { registerAuthoringRoutes } from "@openclinxr/rest";
import { routeById } from "@openclinxr/rest/route-catalog";

const CASE_ID = "f4_built_case_v1";
const ACTOR_ID = "patient_f4_v1";
const SENTINELS = ["SENTINELHIDDENFACT", "SENTINELRECIPEPICK", "SENTINELDRAFT"];
const LEARNER_MESSAGE = "This case is not ready yet. Ask your faculty.";
const GRAPHQL_PATH = routeById("admin-graphql-execute").path;
const ROLES = ["clinical", "psychometric", "legal", "simulationQa"] as const;

function sha(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function draftScenario(): Scenario {
  const base = structuredClone(edChestPainScenario) as unknown as Record<string, unknown>;
  return {
    ...base,
    scenarioId: CASE_ID,
    version: 1,
    title: "F4 built case",
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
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
  files: Record<string, string>;
  writeBundle: (personBytes: string) => void;
};

function lodManifest(personSha: string): Record<string, unknown> {
  // Loader-valid (P3): builder mode enum, and the full tier's bytes/sha256
  // equal the source record exactly as parseHumanoidLodCatalog requires.
  const tier = (id: string, s: string, bytes = 5) => ({ url: `tiers/${id}.glb`, triangles: 1, mode: id === "full" ? "source" : "geometry-only", bytes, sha256: s });
  return {
    schemaVersion: 1,
    note: SENTINELS[1],
    source: { file: "person.glb", bytes: 6, sha256: personSha },
    anatomyProfile: null,
    tiers: {
      room: tier("room", sha("ROOMTIER")),
      approach: tier("approach", sha("APPROACHTIER")),
      full: tier("full", personSha, 6),
    },
    regions: {},
    unavailableRegions: [],
    roomSatisfiedRegions: [],
    initialTier: "room",
    inspectionFallbackTier: "full",
  };
}

/** A room file with a ceiling centred at z +0.08 inside bounds centred on 0, as the chain rooms measure. */
const MEASURABLE_ROOM = JSON.stringify({
  scenes: [{ nodes: [0, 1] }],
  nodes: [{ name: "bedroom_0/0.ceiling", mesh: 0 }, { name: "walls", mesh: 1 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }, { primitives: [{ attributes: { POSITION: 1 } }] }],
  accessors: [{ min: [-2.4, 2.65, -1.87], max: [2.4, 2.65, 2.03] }, { min: [-2.6, 0, -2.2], max: [2.6, 2.65, 2.2] }],
});

/** LAY2 fixture plan (hand-written minimal shape the server converts). */
function layoutPlanFixture(extraItems: unknown[] = []): Record<string, unknown> {
  return {
    schema: "openclinxr.room-layout.v1",
    scenarioId: CASE_ID,
    seed: 27,
    environmentId: "ob_triage_room_v1",
    roomType: "ed_bay",
    roomTypeLabel: "emergency treatment bay",
    status: "planned",
    room: {
      widthM: 4.8,
      depthM: 3.9,
      ceilingHeightM: 2.65,
      standardIndex: 4,
      minAreaM2: 10,
      door: { wall: "south", widthM: 0.9, hingeX: 3.3, swingRect: { x: 3.3, z: 3, w: 0.9, d: 0.9 }, manoeuvreRect: { x: 3.3, z: 2.375, w: 1.355, d: 1.525 } },
      wallFixtures: [
        { name: "Medical services panel", wall: "west", fromM: 0.8, lengthM: 1.58 },
        { name: "Wall clock", wall: "north", fromM: 4.1, lengthM: 0.4 },
      ],
    },
    differsText: "",
    items: [
      {
        itemId: `support-${ACTOR_ID}`, name: "Bed — F4 Patient", kind: "support", supportKind: "bed",
        actorId: ACTOR_ID, centre: { x: 1.525, z: 1.59 }, rotationDeg: 0,
        footprint: { w: 2.15, d: 0.98 }, localW: 2.15, localD: 0.98, sizeSource: "fixture", moved: false, workingSpaces: [],
      },
      {
        itemId: "equipment-bedside-monitor", name: "Monitor", kind: "equipment", equipmentId: "bedside-monitor",
        centre: { x: 4.0, z: 1.2 }, rotationDeg: 90,
        footprint: { w: 0.7, d: 1.0 }, localW: 1.0, localD: 0.7, sizeSource: "fixture", moved: false, workingSpaces: [],
      },
      {
        itemId: "learner", name: "Learner", kind: "learner",
        centre: { x: 1.9, z: 2.6 }, rotationDeg: 180,
        footprint: { w: 0.44, d: 0.44 }, localW: 0.44, localD: 0.44, sizeSource: "fixture", moved: false, workingSpaces: [],
      },
      ...extraItems,
    ],
    contents: [],
    learnerActions: [],
    problems: [],
    workingSpaceTable: [],
    roomAreaTable: [],
  };
}

function makeFixture(scenario: Scenario, opts: { equipment?: boolean; layout?: boolean; unmeasurableRoom?: boolean; extraPlanItems?: unknown[]; restingPose?: boolean; skinHigh?: boolean } = {}): Fixture {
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
  const equipmentPath = join(caseDir, "equipment", "ecg-cart.glb");
  if (opts.equipment === true) {
    mkdirSync(join(caseDir, "equipment"), { recursive: true });
    writeFileSync(equipmentPath, "ECGBYTES");
  }
  const restingPosePath = join(stemDir, "resting_pose", "person.resting-pose.json");
  if (opts.restingPose === true) {
    mkdirSync(join(stemDir, "resting_pose"), { recursive: true });
    writeFileSync(restingPosePath, JSON.stringify({ schema: "openclinxr.settled-pose.v1", posture: "supine" }));
  }
  const skinDir = join(stemDir, "skin_high", "pack");
  const skinHigh = {
    manifest: join(skinDir, "manifest.json"),
    albedo: join(skinDir, "albedo.webp"),
    normal: join(skinDir, "normal.png"),
    roughness: join(skinDir, "roughness.png"),
  };
  if (opts.skinHigh === true) {
    mkdirSync(skinDir, { recursive: true });
    for (const path of Object.values(skinHigh)) writeFileSync(path, `{"bytes":"${path.split("/").pop()}"}`);
  }
  writeFileSync(join(roomDir, "room.glb"), opts.layout === true && opts.unmeasurableRoom !== true ? MEASURABLE_ROOM : "ROOMGLB");
  writeFileSync(join(roomDir, "room.rig.json"), JSON.stringify({ schemaVersion: "openclinxr.lighting-rig.v1" }));
  writeFileSync(join(roomDir, "room.report.json"), JSON.stringify({ ok: true, note: SENTINELS[2] }));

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
    if (opts.restingPose === true) hashFile(restingPosePath);
    if (opts.skinHigh === true) for (const path of Object.values(skinHigh)) hashFile(path);
    const roomHashes: Record<string, string> = {};
    for (const name of ["room.glb", "room.rig.json", "room.report.json"]) {
      const p = join(roomDir, name);
      roomHashes[p] = sha(readFileSync(p));
    }
    const layoutPlanPath = join(caseDir, "room-layout", "ob_triage_room_v1", "room-layout-plan.json");
    if (opts.layout === true) {
      mkdirSync(join(caseDir, "room-layout", "ob_triage_room_v1"), { recursive: true });
      writeFileSync(layoutPlanPath, JSON.stringify(layoutPlanFixture(opts.extraPlanItems), null, 2));
      roomHashes[layoutPlanPath] = sha(readFileSync(layoutPlanPath));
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
          ...(opts.restingPose === true ? { restingPose: restingPosePath } : {}),
          ...(opts.skinHigh === true ? { skinHigh } : {}),
          hashes,
        },
      ],
      room: {
        workdir: roomDir,
        glb: join(roomDir, "room.glb"),
        rig: join(roomDir, "room.rig.json"),
        report: join(roomDir, "room.report.json"),
        ...(opts.layout === true ? { layoutPlan: layoutPlanPath } : {}),
        hashes: roomHashes,
      },
      ...(opts.equipment === true
        ? {
            equipment: [
              {
                equipmentId: "ecg_cart_equipment",
                glb: equipmentPath,
                sha256: sha("ECGBYTES"),
                hashes: { [equipmentPath]: sha("ECGBYTES") },
              },
            ],
          }
        : {}),
      runId: "run_f4_test",
      builtAt: "2026-12-25T00:00:00.000Z",
    };
    writeFileSync(join(caseDir, "bundle-v1.json"), JSON.stringify(bundle, null, 2));
  };
  writeBundle("PERSONBYTES");
  const files: Record<string, string> = {
    person: personPath,
    lodManifest: join(lodDir, "manifest.json"),
    tierRoom: join(lodDir, "tiers", "room.glb"),
    tierApproach: join(lodDir, "tiers", "approach.glb"),
    tierFull: join(lodDir, "tiers", "full.glb"),
    hairGroom: join(hairDir, "hair.cxrhair"),
    hairIndex: join(hairDir, "strand-hair.json"),
    hairManifest: join(hairDir, "manifest.json"),
    roomGlb: join(roomDir, "room.glb"),
    roomRig: join(roomDir, "room.rig.json"),
    roomReport: join(roomDir, "room.report.json"),
    layoutPlan: join(caseDir, "room-layout", "ob_triage_room_v1", "room-layout-plan.json"),
    equipment: equipmentPath,
    restingPose: restingPosePath,
    skinNormal: skinHigh.normal,
  };
  return { runsDir, caseDir, personPath, bundlePath: join(caseDir, "bundle-v1.json"), files, writeBundle };
}

type Sink = ApiPersistenceSink & {
  decisions: ApiScenarioReviewDecisionRecord[];
  setStored: (scenario: Scenario) => void;
  stored: () => Scenario;
};

function makeSink(initial: Scenario): Sink {
  let stored = initial;
  const decisions: ApiScenarioReviewDecisionRecord[] = [];
  return {
    decisions,
    setStored: (scenario) => {
      stored = scenario;
    },
    stored: () => stored,
    listAuthoredScenarios: () => [stored],
    getAuthoredScenario: (id) => (id === stored.scenarioId ? stored : undefined),
    saveAuthoredScenario: (scenario) => {
      stored = scenario;
    },
    saveScenarioReviewDecision: (record) => {
      decisions.push(record);
    },
    listScenarioReviewDecisions: () => decisions,
  };
}

function makeApp(sink: Sink, allowDevDefaultIdentity = true) {
  return ApiApplication.create()
    .withContext(undefined, sink, { auth: { allowDevDefaultIdentity } })
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerAuthoringRoutes(app, ctx);
      registerAdminGraphqlRoutes(app, ctx);
    })
    .build().app;
}

function facultyHeaders() {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signAuthToken({ identity: { subject: "faculty_reviewer_001", role: "faculty" }, secret: DEFAULT_DEV_AUTH_SECRET })}`,
  };
}

function learnerHeaders() {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${signAuthToken({ identity: { subject: "learner_001", role: "learner", learnerId: "learner_001" }, secret: DEFAULT_DEV_AUTH_SECRET })}`,
  };
}

async function graphql(app: ReturnType<typeof makeApp>, operationName: string, query: string, variables: Record<string, unknown>) {
  const response = await app.request(GRAPHQL_PATH, {
    method: "POST",
    headers: facultyHeaders(),
    body: JSON.stringify({ query, operationName, variables }),
  });
  return (await response.json()) as { data?: Record<string, unknown> | null; errors?: Array<{ message: string }> };
}

const DETAIL_QUERY = `query ScenarioDetail($scenarioId: ID!, $version: Int!) { scenario(scenarioId: $scenarioId, version: $version) { scenarioId version authoredContentIdentity } }`;
const SUBMIT_MUTATION = `mutation SubmitScenarioReview($input: ScenarioReviewDecisionInput!) { submitScenarioReview(input: $input) { scenarioId version status } }`;

/** Approve all four gates through the real GraphQL route the admin page calls. */
async function approveFour(app: ReturnType<typeof makeApp>, extraClinicalRefs: string[] = []): Promise<string> {
  const detail = await graphql(app, "ScenarioDetail", DETAIL_QUERY, { scenarioId: CASE_ID, version: 1 });
  const scenario = (detail.data?.["scenario"] ?? {}) as { authoredContentIdentity?: string };
  const identity = scenario.authoredContentIdentity;
  expect(detail.errors).toBeUndefined();
  expect(identity).toBeTruthy();
  for (const reviewerRole of ROLES) {
    const submitted = await graphql(app, "SubmitScenarioReview", SUBMIT_MUTATION, {
      input: {
        scenarioId: CASE_ID,
        version: 1,
        reviewerRole,
        reviewerId: `reviewer_${reviewerRole}`,
        decision: "APPROVED",
        comments: `${reviewerRole} gate read.`,
        evidenceRefs: [
          `authoredContentIdentity:${identity}`,
          `evidence:p1:${reviewerRole}`,
          ...(reviewerRole === "clinical" ? extraClinicalRefs : []),
        ],
      },
    });
    expect(submitted.errors, JSON.stringify(submitted.errors)).toBeUndefined();
  }
  return identity as string;
}

function pinFromSink(sink: Sink): string | undefined {
  for (const record of sink.decisions) {
    const ref = record.evidenceRefs.find((r) => r.startsWith("builtBundleIdentity:"));
    if (ref !== undefined) return ref.slice("builtBundleIdentity:".length);
  }
  return undefined;
}

function snapshotPath(fixture: Fixture, pin: string, workingAbs: string): string {
  return join(fixture.caseDir, "approved-bundle", pin, relative(fixture.caseDir, workingAbs));
}

const cleanups: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  delete process.env["OPENCLINXR_RECIPE_RUNS_DIR"];
  for (const dir of cleanups.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(opts: { equipment?: boolean; layout?: boolean; unmeasurableRoom?: boolean; extraPlanItems?: unknown[]; restingPose?: boolean; skinHigh?: boolean; scenario?: Scenario } = {}) {
  const scenario = opts.scenario ?? draftScenario();
  const fixture = makeFixture(scenario, opts);
  cleanups.push(fixture.runsDir);
  process.env["OPENCLINXR_RECIPE_RUNS_DIR"] = fixture.runsDir;
  const sink = makeSink(scenario);
  const app = makeApp(sink);
  return { scenario, fixture, sink, app };
}

async function learnerGet(app: ReturnType<typeof makeApp>) {
  return app.request(`/scenarios/${CASE_ID}/built-bundle`);
}

// Damages and rereads real build files dozens of times: over 5 s on a busy machine.
describe("P1 built bundle play (server)", { timeout: 60_000 }, () => {
  it("approval through the review route records the server-resolved identity, snapshots at approval, and plays the approved bytes after a rebuild", async () => {
    const { fixture, sink, app } = setup();
    const fakePin = "0".repeat(64);
    await approveFour(app, [`builtBundleIdentity:${fakePin}`]);

    // Snapshot exists at approval time, before any play request.
    const pin = pinFromSink(sink);
    expect(pin).toMatch(/^[a-f0-9]{64}$/);
    expect(pin).not.toBe(fakePin);
    expect(sink.decisions.some((d) => d.evidenceRefs.includes(`builtBundleIdentity:${fakePin}`))).toBe(false);
    expect(existsSync(join(fixture.caseDir, "approved-bundle", pin as string, "bundle-v1.json"))).toBe(true);
    expect(sink.stored().status).toBe("approved");

    const first = await learnerGet(app);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { bundleIdentity: string; actors: Array<{ glb: string }> };
    expect(firstBody.bundleIdentity).toBe(pin);

    // Rebuild with other bytes: learner still gets the approved snapshot bytes.
    fixture.writeBundle("OTHERPERSON");
    const after = await learnerGet(app);
    expect(after.status).toBe(200);
    const afterBody = (await after.json()) as { bundleIdentity: string; actors: Array<{ glb: string }> };
    expect(afterBody.bundleIdentity).toBe(pin);
    const glb = await app.request(afterBody.actors[0]!.glb);
    expect(glb.status).toBe(200);
    expect(await glb.text()).toBe("PERSONBYTES");
  });

  it("faculty case names the verified build being approved, or null when none is built", async () => {
    const { fixture, sink, app } = setup();
    const FACULTY_QUERY = `query FacultyScenarioCase($scenarioId: ID!, $version: Int!) { facultyScenarioCase(scenarioId: $scenarioId, version: $version) { scenarioId builtBundleIdentity hasFactoryRecipe } }`;
    const before = await graphql(app, "FacultyScenarioCase", FACULTY_QUERY, { scenarioId: CASE_ID, version: 1 });
    const beforeCase = (before.data?.["facultyScenarioCase"] ?? {}) as { builtBundleIdentity?: string | null; hasFactoryRecipe?: boolean };
    expect(before.errors).toBeUndefined();
    expect(beforeCase.builtBundleIdentity).toMatch(/^[a-f0-9]{64}$/);
    // P3: the draft fixture carries a recipe; presence only, never picks.
    expect(beforeCase.hasFactoryRecipe).toBe(true);

    rmSync(fixture.bundlePath);
    const missing = await graphql(app, "FacultyScenarioCase", FACULTY_QUERY, { scenarioId: CASE_ID, version: 1 });
    const missingCase = (missing.data?.["facultyScenarioCase"] ?? {}) as { builtBundleIdentity?: string | null };
    expect(missingCase.builtBundleIdentity).toBeNull();

    // A shipped bank case carries no recipe and no built identity.
    const bank = await graphql(app, "FacultyScenarioCase", FACULTY_QUERY, { scenarioId: "ed_chest_pain_priority_v1", version: 1 });
    const bankCase = (bank.data?.["facultyScenarioCase"] ?? {}) as { builtBundleIdentity?: string | null; hasFactoryRecipe?: boolean };
    expect(bank.errors).toBeUndefined();
    expect(bankCase.hasFactoryRecipe).toBe(false);
    expect(bankCase.builtBundleIdentity).toBeNull();
    void sink;
  });

  it("serves the approved bundle through fixed slots, hash-checked, with secrecy on every learner-reachable slot", async () => {
    const { sink, app } = setup();
    await approveFour(app);
    const pin = pinFromSink(sink);
    expect(pin).toBeTruthy();

    const res = await learnerGet(app);
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const sentinel of SENTINELS) expect(text).not.toContain(sentinel);
    expect(text).not.toContain("Volumes/files");
    expect(text).not.toContain("recipe");
    const body = JSON.parse(text) as {
      play: string;
      bundleIdentity: string;
      actors: Array<{ actorId: string; glb: string; lodCatalog: string; hairIndex: string; hairGroom: string; hairManifest?: string }>;
      room: { glb: string; rig: string };
      equipment: unknown[];
    };
    expect(body.play).toBe("built");
    expect(body.bundleIdentity).toBe(pin);
    expect(body.actors[0]?.actorId).toBe(ACTOR_ID);
    expect(body.actors[0]?.hairManifest).toBeUndefined();
    expect(body.equipment).toEqual([]);

    const reachable: Array<{ url: string; expectBytes?: string }> = [
      { url: body.actors[0]!.glb, expectBytes: "PERSONBYTES" },
      { url: body.actors[0]!.hairIndex },
      { url: body.actors[0]!.hairGroom, expectBytes: "GROOMBYTES" },
      { url: body.actors[0]!.lodCatalog },
      { url: body.room.glb, expectBytes: "ROOMGLB" },
      { url: body.room.rig },
    ];
    const catalogRes = await app.request(body.actors[0]!.lodCatalog);
    expect(catalogRes.status).toBe(200);
    const catalogBody = (await catalogRes.json()) as { tiers: Record<string, { url: string }> };
    for (const tier of ["room", "approach", "full"]) {
      reachable.push({ url: new URL(catalogBody.tiers[tier]!.url, `http://localhost${body.actors[0]!.lodCatalog}`).pathname });
    }
    expect(catalogBody.tiers["room"]?.url).toBe("tiers/room.glb");

    for (const slot of reachable) {
      const r = await app.request(slot.url);
      expect(r.status, slot.url).toBe(200);
      const bytes = await r.text();
      for (const sentinel of SENTINELS) expect(bytes, slot.url).not.toContain(sentinel);
      if (slot.expectBytes !== undefined) expect(bytes).toBe(slot.expectBytes);
    }

    // Slots the client does not need are not served at all.
    for (const slot of ["a0hairmanifest", "roomreport", "a0lodmanifest"]) {
      const r = await app.request(`/scenarios/${CASE_ID}/built-bundle/files/${slot}`);
      expect(r.status, slot).toBe(404);
      const bytes = await r.text();
      for (const sentinel of SENTINELS) expect(bytes, slot).not.toContain(sentinel);
    }
  });

  it("refuses traversal and absolute paths without reaching the file system", async () => {
    const { app } = setup();
    await approveFour(app);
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

  it("every file kind counts: remove or corrupt each in the working copy and the snapshot, learner gets 409 each time", async () => {
    const kinds = [
      "person", "lodManifest", "tierRoom", "tierApproach", "tierFull",
      "hairGroom", "hairIndex", "hairManifest", "roomGlb", "roomRig", "roomReport",
    ] as const;
    for (const kind of kinds) {
      for (const mode of ["corrupt", "remove"] as const) {
        const { fixture, sink, app } = setup();
        await approveFour(app);
        const pin = pinFromSink(sink) as string;
        const working = fixture.files[kind]!;
        const snap = snapshotPath(fixture, pin, working);
        if (mode === "corrupt") {
          writeFileSync(working, "CORRUPTED!");
          writeFileSync(snap, "CORRUPTED!");
        } else {
          rmSync(working);
          rmSync(snap);
        }
        const res = await learnerGet(app);
        expect(res.status, `${kind}/${mode}`).toBe(409);
        const body = (await res.json()) as { error: string };
        expect(body.error, `${kind}/${mode}`).toBe(LEARNER_MESSAGE);
        cleanups.pop();
        rmSync(fixture.runsDir, { recursive: true, force: true });
      }
    }
  });

  it("a changed byte in a pinned LOD tier reads damaged in faculty preview, not older than the picture", async () => {
    const { fixture, sink, app } = setup();
    await approveFour(app);
    const pin = pinFromSink(sink) as string;
    writeFileSync(fixture.files["tierRoom"]!, "ROOMTIERX");
    writeFileSync(snapshotPath(fixture, pin, fixture.files["tierRoom"]!), "ROOMTIERX");

    const learner = await learnerGet(app);
    expect(learner.status).toBe(409);
    expect(((await learner.json()) as { error: string }).error).toBe(LEARNER_MESSAGE);

    const preview = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`, { headers: learnerHeaders() });
    expect(preview.status).toBe(409);
    const faculty = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`);
    expect(faculty.status).toBe(200);
    const facultyBody = (await faculty.json()) as { play: string; reason: string; message: string };
    expect(facultyBody.play).toBe("refused_preview");
    expect(facultyBody.reason).toBe("damaged_bundle");
    expect(facultyBody.message).toContain("damaged");
  });

  it("approving a case with a build recipe but no complete build is refused at approval time (P2)", async () => {
    const { fixture, sink, app } = setup();
    rmSync(fixture.bundlePath);
    const detail = await graphql(app, "ScenarioDetail", DETAIL_QUERY, { scenarioId: CASE_ID, version: 1 });
    const identity = (detail.data?.["scenario"] ?? {}) as { authoredContentIdentity?: string };
    const submitted = await graphql(app, "SubmitScenarioReview", SUBMIT_MUTATION, {
      input: {
        scenarioId: CASE_ID,
        version: 1,
        reviewerRole: "clinical",
        reviewerId: "reviewer_clinical",
        decision: "APPROVED",
        comments: "clinical gate read.",
        evidenceRefs: [`authoredContentIdentity:${identity.authoredContentIdentity}`, "evidence:p2:no-build"],
      },
    });
    expect(submitted.errors).toBeDefined();
    expect(JSON.stringify(submitted.errors)).toContain("no complete build");
    expect(sink.stored().status).not.toBe("approved");
    expect(pinFromSink(sink)).toBeUndefined();
    expect((await learnerGet(app)).status).toBe(404);
  });

  it("approving a case with no build recipe and no complete build: case approval works as before, no pin, play refuses missing; building after approval reads older than the picture", async () => {
    const scenario = draftScenario() as unknown as Record<string, unknown>;
    delete scenario["factoryRecipe"];
    const { fixture, sink, app } = setup({ scenario: scenario as unknown as Scenario });
    rmSync(fixture.bundlePath);
    await approveFour(app);
    expect(sink.stored().status).toBe("approved");
    expect(pinFromSink(sink)).toBeUndefined();

    const learner = await learnerGet(app);
    expect(learner.status).toBe(409);
    expect(((await learner.json()) as { error: string }).error).toBe(LEARNER_MESSAGE);

    const facultyMissing = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`);
    expect(facultyMissing.status).toBe(200);
    const missingBody = (await facultyMissing.json()) as { reason: string; message: string };
    expect(missingBody.reason).toBe("missing_bundle");
    expect(missingBody.message).toContain("Build the patient and room");

    // Build after approval: still refused, now as older than the picture.
    fixture.writeBundle("PERSONBYTES");
    const afterBuild = await learnerGet(app);
    expect(afterBuild.status).toBe(409);
    const facultyAfter = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`);
    const afterBody = (await facultyAfter.json()) as { reason: string; message: string };
    expect(afterBody.reason).toBe("stale_approval");
    expect(afterBody.message).toContain("older than the picture, review again");
  });

  it("the newest approval decides: a newer approval with no pin never falls back to an older pin (P2)", async () => {
    const { fixture, sink, app } = setup();
    await approveFour(app);
    const pin = pinFromSink(sink) as string;
    expect(existsSync(join(fixture.caseDir, "approved-bundle", pin, "bundle-v1.json"))).toBe(true);
    const identity = authoredScenarioContentIdentity(sink.stored());
    sink.decisions.push({
      scenarioId: CASE_ID,
      version: 1,
      reviewerRole: "clinical",
      reviewerId: "reviewer_clinical",
      decision: "approved",
      comments: "re-approved with no build present",
      evidenceRefs: [`authoredContentIdentity:${identity}`],
      reviewedAt: "2999-01-01T00:00:00.000Z",
    });
    // Working bundle gone: the no-pin newest approval means missing build,
    // even though the older pinned snapshot still exists on disk.
    rmSync(fixture.bundlePath);
    const learner = await learnerGet(app);
    expect(learner.status).toBe(409);
    expect(((await learner.json()) as { error: string }).error).toBe(LEARNER_MESSAGE);
    const faculty = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`);
    const facultyBody = (await faculty.json()) as { reason: string };
    expect(facultyBody.reason).toBe("missing_bundle");

    // Working build present again: still refused (older than the picture),
    // never the older snapshot.
    fixture.writeBundle("PERSONBYTES");
    expect((await learnerGet(app)).status).toBe(409);
    const facultyAfter = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`);
    expect(((await facultyAfter.json()) as { reason: string }).reason).toBe("stale_approval");
  });

  it("approving an incomplete build (corrupt room report, unexpected LOD tier URL, missing room GLB entry) is refused at approval time for a recipe case and records no pin (P2)", async () => {
    const expectApprovalRefused = async (app: ReturnType<typeof makeApp>) => {
      const detail = await graphql(app, "ScenarioDetail", DETAIL_QUERY, { scenarioId: CASE_ID, version: 1 });
      const identity = (detail.data?.["scenario"] ?? {}) as { authoredContentIdentity?: string };
      const submitted = await graphql(app, "SubmitScenarioReview", SUBMIT_MUTATION, {
        input: {
          scenarioId: CASE_ID,
          version: 1,
          reviewerRole: "clinical",
          reviewerId: "reviewer_clinical",
          decision: "APPROVED",
          comments: "clinical gate read.",
          evidenceRefs: [`authoredContentIdentity:${identity.authoredContentIdentity}`, "evidence:p2:incomplete"],
        },
      });
      expect(submitted.errors).toBeDefined();
      expect(JSON.stringify(submitted.errors)).toContain("no complete build");
    };
    // Corrupt room report at approval time.
    {
      const { fixture, sink, app } = setup();
      writeFileSync(fixture.files["roomReport"]!, "CORRUPTED!");
      await expectApprovalRefused(app);
      expect(sink.stored().status).not.toBe("approved");
      expect(pinFromSink(sink)).toBeUndefined();
      expect((await learnerGet(app)).status).toBe(404);
    }
    // Unexpected LOD tier URL in the manifest the bundle hashes.
    {
      const { fixture, sink, app } = setup();
      const manifestPath = fixture.files["lodManifest"]!;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { tiers: Record<string, { url: string }> };
      manifest.tiers["room"]!.url = "tiers/evil.glb";
      writeFileSync(manifestPath, JSON.stringify(manifest));
      const bundle = JSON.parse(readFileSync(fixture.bundlePath, "utf8")) as {
        actors: Array<{ hashes: Record<string, string>; lod: string }>;
      };
      bundle.actors[0]!.hashes[bundle.actors[0]!.lod] = sha(readFileSync(manifestPath));
      writeFileSync(fixture.bundlePath, JSON.stringify(bundle, null, 2));
      await expectApprovalRefused(app);
      expect(pinFromSink(sink)).toBeUndefined();
      expect((await learnerGet(app)).status).toBe(404);
    }
    // Room GLB entry removed from the bundle where the recipe says there is one.
    {
      const { fixture, sink, app } = setup();
      const bundle = JSON.parse(readFileSync(fixture.bundlePath, "utf8")) as {
        room: { glb?: string; hashes: Record<string, string> };
      };
      const glbPath = bundle.room.glb as string;
      delete bundle.room.glb;
      delete bundle.room.hashes[glbPath];
      writeFileSync(fixture.bundlePath, JSON.stringify(bundle, null, 2));
      await expectApprovalRefused(app);
      expect(pinFromSink(sink)).toBeUndefined();
      expect((await learnerGet(app)).status).toBe(404);
    }
    // Hair groom entry removed.
    {
      const { fixture, sink, app } = setup();
      const bundle = JSON.parse(readFileSync(fixture.bundlePath, "utf8")) as {
        actors: Array<{ hair: { groom?: string }; hashes: Record<string, string> }>;
      };
      const groomPath = bundle.actors[0]!.hair.groom as string;
      delete bundle.actors[0]!.hair.groom;
      delete bundle.actors[0]!.hashes[groomPath];
      writeFileSync(fixture.bundlePath, JSON.stringify(bundle, null, 2));
      await expectApprovalRefused(app);
      expect(pinFromSink(sink)).toBeUndefined();
      expect((await learnerGet(app)).status).toBe(404);
    }
  });

  it("faculty preview uses the faculty guard: learner tokens refuse with the generic message and the precise reason in the server log; faculty and dev-default admin preview", async () => {
    const { fixture, sink, app } = setup();
    await approveFour(app);
    const pin = pinFromSink(sink) as string;
    writeFileSync(fixture.personPath, "CORRUPTED!");
    writeFileSync(snapshotPath(fixture, pin, fixture.personPath), "CORRUPTED!");

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const learnerPreview = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`, { headers: learnerHeaders() });
    expect(learnerPreview.status).toBe(409);
    const learnerBody = (await learnerPreview.json()) as { error: string; reason?: string };
    expect(learnerBody.error).toBe(LEARNER_MESSAGE);
    expect(learnerBody.reason).toBeUndefined();
    expect(warn.mock.calls.flat().join(" ")).toContain("damaged_bundle");
    expect(warn.mock.calls.flat().join(" ")).toContain(CASE_ID);

    const facultyPreview = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`, { headers: facultyHeaders() });
    expect(facultyPreview.status).toBe(200);
    const facultyBody = (await facultyPreview.json()) as { play: string; reason: string; message: string };
    expect(facultyBody.play).toBe("refused_preview");
    expect(facultyBody.reason).toBe("damaged_bundle");
    expect(facultyBody.message).toContain("Build the patient and room");

    // Slot serving under a learner preview flag is refused the same way.
    const slot = await app.request(`/scenarios/${CASE_ID}/built-bundle/files/a0glb?preview=faculty`, { headers: learnerHeaders() });
    expect(slot.status).toBe(409);
    expect(((await slot.json()) as { error: string }).error).toBe(LEARNER_MESSAGE);
  });

  it("a refusal is not cached: restoring the damaged files plays again on the same app", async () => {
    const { fixture, sink, app } = setup();
    await approveFour(app);
    const pin = pinFromSink(sink) as string;
    const snapPerson = snapshotPath(fixture, pin, fixture.personPath);
    writeFileSync(fixture.personPath, "CORRUPTED!");
    writeFileSync(snapPerson, "CORRUPTED!");
    expect((await learnerGet(app)).status).toBe(409);
    fixture.writeBundle("PERSONBYTES");
    writeFileSync(snapPerson, "PERSONBYTES");
    const good = await learnerGet(app);
    expect(good.status).toBe(200);
  });

  it("a case changed after approval is stale and refuses learners with the generic message", async () => {
    const { sink, app } = setup();
    await approveFour(app);
    sink.setStored({ ...sink.stored(), title: "Changed after approval" } as Scenario);
    const learner = await learnerGet(app);
    expect(learner.status).toBe(409);
    expect(((await learner.json()) as { error: string }).error).toBe(LEARNER_MESSAGE);
    const faculty = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`);
    const facultyBody = (await faculty.json()) as { reason: string };
    // Title changed after approval: no decision matches the new authored
    // identity, so there is no pin and the bundle recorded the old case
    // identity — the one correct reason is stale_bundle.
    expect(facultyBody.reason).toBe("stale_bundle");
  });

  it("with no pin an authored case refuses even when a complete build exists (no legacy fallback)", async () => {
    const { sink, app } = setup();
    // Approved in the store shape the route reads, complete build present,
    // but no approval ever recorded a built-bundle pin.
    sink.setStored({ ...sink.stored(), status: "approved" } as Scenario);
    const learner = await learnerGet(app);
    expect(learner.status).toBe(409);
    expect(((await learner.json()) as { error: string }).error).toBe(LEARNER_MESSAGE);
  });

  it("a shipped bank case reports shipped play with no bundle urls", async () => {
    const { app } = setup();
    const res = await app.request("/scenarios/ed_chest_pain_priority_v1/built-bundle");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { play: string };
    expect(body.play).toBe("shipped");
  });

  it("per-kind damage in the snapshot copy alone (12 kinds): faculty reason names the damage, learner text is only the generic message (P2)", async () => {
    const kinds = [
      "person", "lodManifest", "tierRoom", "tierApproach", "tierFull",
      "hairGroom", "hairIndex", "hairManifest", "roomGlb", "roomRig", "roomReport", "equipment",
    ] as const;
    for (const kind of kinds) {
      const { fixture, sink, app } = setup({ equipment: true });
      await approveFour(app);
      const pin = pinFromSink(sink) as string;
      const working = fixture.files[kind]!;
      // Corrupt ONLY the snapshot copy; the working copy stays intact.
      writeFileSync(snapshotPath(fixture, pin, working), "CORRUPTED!");

      const learner = await learnerGet(app);
      expect(learner.status, kind).toBe(409);
      expect(await learner.json(), kind).toEqual({ error: LEARNER_MESSAGE });

      const faculty = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`);
      expect(faculty.status, kind).toBe(200);
      const facultyBody = (await faculty.json()) as { reason: string; message: string };
      expect(facultyBody.reason, kind).toBe("damaged_bundle");
      expect(facultyBody.message, kind).toContain("damaged");
      cleanups.pop();
      rmSync(fixture.runsDir, { recursive: true, force: true });
    }
  });

  it("an unreadable LOD manifest in the snapshot is damaged_bundle, never stale_approval (P2)", async () => {
    const { fixture, sink, app } = setup();
    await approveFour(app);
    const pin = pinFromSink(sink) as string;
    writeFileSync(snapshotPath(fixture, pin, fixture.files["lodManifest"]!), "NOT JSON AT ALL");
    const faculty = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`);
    const facultyBody = (await faculty.json()) as { reason: string; message: string };
    expect(facultyBody.reason).toBe("damaged_bundle");
    expect(facultyBody.message).toContain("damaged");
    const learner = await learnerGet(app);
    expect(learner.status).toBe(409);
    expect(await learner.json()).toEqual({ error: LEARNER_MESSAGE });
  });

  it("learner file, LOD catalog and tier routes carry only the generic message when a served file stops verifying; faculty gets the precise reason (P2)", async () => {
    const { fixture, sink, app } = setup();
    await approveFour(app);
    const pin = pinFromSink(sink) as string;
    const manifest = (await (await learnerGet(app)).json()) as {
      actors: Array<{ glb: string; lodCatalog: string }>;
    };
    const personUrl = manifest.actors[0]!.glb;
    const catalogUrl = manifest.actors[0]!.lodCatalog;
    const corruptKeepingStat = (abs: string, bytes: string) => {
      const before = statSync(abs);
      const original = readFileSync(abs);
      const padded = Buffer.from(bytes.padEnd(original.length, "x").slice(0, original.length));
      writeFileSync(abs, padded);
      utimesSync(abs, before.atime, before.mtime);
    };
    // Person file slot: the cached built resolution still answers, the
    // per-serve hash check is what fails.
    corruptKeepingStat(snapshotPath(fixture, pin, fixture.files["person"]!), "CORRUPTED!");
    const learnerFile = await app.request(personUrl);
    expect(learnerFile.status).toBe(409);
    expect(await learnerFile.json()).toEqual({ error: LEARNER_MESSAGE });
    const facultyFile = await app.request(`${personUrl}?preview=faculty`);
    expect(facultyFile.status).toBe(409);
    const facultyFileBody = (await facultyFile.json()) as { error: string; reason?: string };
    expect(facultyFileBody.reason).toBe("damaged_bundle");
    expect(facultyFileBody.error).toContain("damaged");
    // Restore the snapshot person, then break the LOD catalog bytes only.
    writeFileSync(snapshotPath(fixture, pin, fixture.files["person"]!), "PERSONBYTES");
    const freshManifest = (await (await learnerGet(app)).json()) as typeof manifest;
    corruptKeepingStat(snapshotPath(fixture, pin, fixture.files["lodManifest"]!), "CORRUPTED!");
    const learnerCatalog = await app.request(freshManifest.actors[0]!.lodCatalog);
    expect(learnerCatalog.status).toBe(409);
    expect(await learnerCatalog.json()).toEqual({ error: LEARNER_MESSAGE });
    const facultyCatalog = await app.request(`${freshManifest.actors[0]!.lodCatalog}?preview=faculty`);
    const facultyCatalogBody = (await facultyCatalog.json()) as { error: string; reason?: string };
    expect(facultyCatalogBody.reason).toBe("damaged_bundle");
    expect(facultyCatalogBody.error).toContain("damaged");
    // Tier route breaks the same way.
    corruptKeepingStat(snapshotPath(fixture, pin, fixture.files["tierRoom"]!), "CORRUPTED!");
    const tierUrl = `${catalogUrl.replace(/manifest\.json$/u, "")}tiers/room.glb`;
    const learnerTier = await app.request(tierUrl);
    expect(learnerTier.status).toBe(409);
    expect(await learnerTier.json()).toEqual({ error: LEARNER_MESSAGE });
  });

  it("the learner LOD catalog allow-lists fields at every depth: sentinels planted in regions, anatomyProfile, unavailableRegions, roomSatisfiedRegions and tiers never serve (P2 sentinel, P3 behaviour)", async () => {
    const SENT = "SENTINELP2SECRET";
    const rehashLod = (fixture: Fixture) => {
      const manifestPath = fixture.files["lodManifest"]!;
      const bundle = JSON.parse(readFileSync(fixture.bundlePath, "utf8")) as {
        actors: Array<{ hashes: Record<string, string>; lod: string }>;
      };
      bundle.actors[0]!.hashes[bundle.actors[0]!.lod] = sha(readFileSync(manifestPath));
      writeFileSync(fixture.bundlePath, JSON.stringify(bundle, null, 2));
    };

    // Phase 1 (P3): sentinels in UNKNOWN keys at every depth are dropped;
    // every valid known value passes through unchanged.
    {
      const { fixture, app } = setup();
      const manifestPath = fixture.files["lodManifest"]!;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
      manifest["anatomyProfile"] = "mpfb-test.profile";
      manifest["source"] = { ...(manifest["source"] as Record<string, unknown>), note: SENT };
      const tiers = manifest["tiers"] as Record<string, Record<string, unknown>>;
      tiers["room"] = { ...tiers["room"], note: SENT };
      manifest["regions"] = {
        face: { url: "regions/face.bin", bytes: 10, sha256: "b".repeat(64), baseTier: "room", note: SENT },
      };
      manifest["unavailableRegions"] = [{ name: "foot", fallbackTier: "full", reason: "regional-build-unavailable", note: SENT }];
      manifest["roomSatisfiedRegions"] = ["hand"];
      manifest["note"] = SENT;
      writeFileSync(manifestPath, JSON.stringify(manifest));
      rehashLod(fixture);
      await approveFour(app);

      const manifestRes = await learnerGet(app);
      expect(manifestRes.status).toBe(200);
      const manifestBody = (await manifestRes.json()) as { actors: Array<{ lodCatalog: string }> };
      const catalogRes = await app.request(manifestBody.actors[0]!.lodCatalog);
      expect(catalogRes.status).toBe(200);
      const text = await catalogRes.text();
      expect(text).not.toContain(SENT);
      const catalog = JSON.parse(text) as {
        anatomyProfile: unknown;
        regions: Record<string, Record<string, unknown>>;
        unavailableRegions: unknown[];
        roomSatisfiedRegions: string[];
        tiers: Record<string, Record<string, unknown>>;
        source: Record<string, unknown>;
      };
      expect(catalog.anatomyProfile).toBe("mpfb-test.profile");
      expect(catalog.regions["face"]).toEqual({
        url: "regions/face.bin",
        bytes: 10,
        sha256: "b".repeat(64),
        baseTier: "room",
      });
      expect(Object.keys(catalog.regions)).toEqual(["face"]);
      expect(catalog.unavailableRegions).toEqual([{ name: "foot", fallbackTier: "full", reason: "regional-build-unavailable" }]);
      expect(catalog.roomSatisfiedRegions).toEqual(["hand"]);
      expect(catalog.tiers["room"]?.["url"]).toBe("tiers/room.glb");
      expect(catalog.tiers["room"]?.["mode"]).toBe("geometry-only");
      expect(catalog.source["file"]).toBe("person.glb");
    }

    // Phase 2 (P3): a sentinel in a KNOWN required field is a damaged
    // build — refused on the catalog route, never served sanitized and
    // never silently rewritten. The sentinel still never serves.
    {
      const { fixture, app } = setup();
      const manifestPath = fixture.files["lodManifest"]!;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
      manifest["anatomyProfile"] = SENT;
      const tiers = manifest["tiers"] as Record<string, Record<string, unknown>>;
      tiers["room"] = { ...tiers["room"], mode: SENT };
      manifest["regions"] = {
        face: { url: "regions/face.bin", bytes: 10, sha256: "b".repeat(64), baseTier: "room" },
        [SENT]: { url: "regions/x.bin", bytes: 1, sha256: "c".repeat(64), baseTier: "room" },
      };
      manifest["unavailableRegions"] = [{ name: "foot", fallbackTier: "full", reason: SENT }];
      manifest["roomSatisfiedRegions"] = [SENT, "hand"];
      writeFileSync(manifestPath, JSON.stringify(manifest));
      rehashLod(fixture);
      await approveFour(app);

      const manifestRes = await learnerGet(app);
      expect(manifestRes.status).toBe(200);
      const manifestBody = (await manifestRes.json()) as { actors: Array<{ lodCatalog: string }> };
      const catalogRes = await app.request(manifestBody.actors[0]!.lodCatalog);
      expect(catalogRes.status).toBe(409);
      const learnerText = await catalogRes.text();
      expect(learnerText).not.toContain(SENT);
      expect(JSON.parse(learnerText)).toEqual({ error: LEARNER_MESSAGE });

      const facultyRes = await app.request(`${manifestBody.actors[0]!.lodCatalog}?preview=faculty`);
      expect(facultyRes.status).toBe(409);
      const facultyText = await facultyRes.text();
      expect(facultyText).not.toContain(SENT);
      const facultyBody = JSON.parse(facultyText) as { error: string; reason?: string };
      expect(facultyBody.reason).toBe("damaged_bundle");
      expect(facultyBody.error).toContain("damaged");
    }
  });

  it("assetReadiness preparationStatus follows the real build state for an authored case (P2)", async () => {
    const { fixture, app } = setup();
    const READINESS_QUERY = `query AssetReadiness($scenarioId: ID!, $version: Int!) { assetReadiness(scenarioId: $scenarioId, version: $version) { preparationStatus } }`;
    const built = await graphql(app, "AssetReadiness", READINESS_QUERY, { scenarioId: CASE_ID, version: 1 });
    expect(((built.data?.["assetReadiness"] ?? {}) as { preparationStatus?: string }).preparationStatus).toBe("prepared");
    rmSync(fixture.bundlePath);
    const missing = await graphql(app, "AssetReadiness", READINESS_QUERY, { scenarioId: CASE_ID, version: 1 });
    expect(((missing.data?.["assetReadiness"] ?? {}) as { preparationStatus?: string }).preparationStatus).toBe("not_prepared");
  });

  it("an unapproved authored case is not_approved, never a shipped stand-in", async () => {
    const { app } = setup();
    const res = await app.request(`/scenarios/${CASE_ID}/built-bundle`);
    expect(res.status).toBe(404);
    const body = (await res.json()) as { reason: string };
    expect(body.reason).toBe("not_approved");
  });

  it("LAY2: the served manifest carries planned placements in runtime coordinates; old bundles carry none", async () => {
    const { planToRuntime } = (await import("@openclinxr/room-building/room-layout")).roomLayoutCoordinates;
    // Old bundle (no layoutPlan): manifest has no layout key at all.
    {
      const { app } = setup();
      await approveFour(app);
      const body = (await (await learnerGet(app)).json()) as Record<string, unknown>;
      expect(body).not.toHaveProperty("layout");
    }
    // Planned bundle: layout converts through the one mapping, with the
    // frame measured from the fixture room file (interior centre z +0.08,
    // all-centre 0) and OB descriptor depth 3.05.
    const { fixture, sink, app } = setup({ layout: true });
    await approveFour(app);
    const pin = pinFromSink(sink) as string;
    expect(existsSync(snapshotPath(fixture, pin, fixture.files["layoutPlan"]!))).toBe(true);
    const res = await learnerGet(app);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      layout?: {
        supports: Array<{ actorId?: string; glbFileName: string; fixtureSlotId: string; position: { x: number; z: number }; headingRadians: number; deckTopYMeters?: number }>;
        actors: Array<{ actorId: string; posture: string; position: { x: number; z: number }; headingRadians: number; supportInstanceId?: string }>;
        equipment: Array<{ equipmentId: string; position: { x: number; z: number }; headingRadians: number }>;
        wallFixtures: Array<{ name: string; wall: string; centre: { x: number; y: number; z: number } }>;
        learnerStart?: { position: { x: number; y: number; z: number }; lookAt: { x: number; y: number; z: number } };
      };
    };
    expect(body.layout).toBeDefined();
    const frame = { interiorCentreGlb: { x: 0, z: 0.08 }, allCentreGlb: { x: 0, z: 0 } };
    const room = { widthM: 4.8, depthM: 3.9 };
    const expectedBed = planToRuntime({ x: 1.525, z: 1.59 }, room, frame, 3.05);
    const bedSupport = body.layout!.supports.find((s) => s.actorId === ACTOR_ID);
    expect(bedSupport?.glbFileName).toBe("hospital-bed-sketchfab-ccby.glb");
    expect(bedSupport?.position.x).toBeCloseTo(expectedBed.x, 9);
    expect(bedSupport?.position.z).toBeCloseTo(expectedBed.z, 9);
    expect(Math.abs(bedSupport?.headingRadians ?? 0)).toBeCloseTo(Math.PI, 9);
    const patient = body.layout!.actors.find((a) => a.actorId === ACTOR_ID);
    expect(patient?.posture).toBe("supine");
    expect(patient?.headingRadians).toBeCloseTo(0, 9);
    expect(patient?.supportInstanceId).toBe("ob_triage_room_v1:stretcher");
    const monitor = body.layout!.equipment.find((e) => e.equipmentId === "bedside_monitor_equipment");
    expect(monitor).toBeDefined();
    expect(monitor!.headingRadians).toBeCloseTo(-Math.PI / 2, 9);
    const panel = body.layout!.wallFixtures.find((f) => f.name === "Medical services panel");
    expect(panel?.wall).toBe("west");
    const expectedPanel = planToRuntime({ x: 0.125, z: 0.8 + 1.58 / 2 }, room, frame, 3.05);
    expect(panel?.centre.x).toBeCloseTo(expectedPanel.x, 9);
    expect(panel?.centre.z).toBeCloseTo(expectedPanel.z, 9);
    expect(body.layout!.learnerStart?.position.y).toBe(1.6);
    expect(body.layout!.learnerStart?.lookAt.x).toBeCloseTo(expectedBed.x - 0.55, 9);
  });

  it("LAY2: two seated people each get their own chair", async () => {
    const chair = (actorId: string, x: number) => ({
      itemId: `chair-${actorId}`, name: `Chair — ${actorId}`, kind: "chair", actorId,
      centre: { x, z: 3.5 }, rotationDeg: 180, footprint: { w: 0.375, d: 0.375 }, localW: 0.375, localD: 0.375,
      sizeSource: "fixture", moved: false, workingSpaces: [],
    });
    const { app } = setup({ layout: true, extraPlanItems: [chair("relative_1", 1.0), chair("relative_2", 2.2)] });
    await approveFour(app);
    const body = (await (await learnerGet(app)).json()) as { layout: { actors: Array<{ actorId: string; supportInstanceId?: string }> } };
    const idOf = (actorId: string) => body.layout.actors.find((a) => a.actorId === actorId)?.supportInstanceId;
    expect(idOf("relative_1")).toBe("ob_triage_room_v1:family_chair");
    expect(idOf("relative_2")).toBe("ob_triage_room_v1:family_chair_2");
  });

  it("LAY2: a planned room whose file cannot be measured is refused, not placed by a guess", async () => {
    const { app } = setup({ layout: true, unmeasurableRoom: true });
    await expect(approveFour(app)).rejects.toThrow("no complete build");
    expect((await learnerGet(app)).status).toBe(404);
  });

  it("PHY9: a declared resting pose is served as its own slot and hash-checked like the other files", async () => {
    // Old bundle (no restingPose declared): manifest carries no pose slot.
    {
      const { app } = setup();
      await approveFour(app);
      const body = (await (await learnerGet(app)).json()) as { actors: Array<Record<string, unknown>> };
      expect(body.actors[0]).not.toHaveProperty("restingPose");
    }
    const { fixture, sink, app } = setup({ restingPose: true });
    await approveFour(app);
    const pin = pinFromSink(sink) as string;
    expect(existsSync(snapshotPath(fixture, pin, fixture.files["restingPose"]!))).toBe(true);
    const body = (await (await learnerGet(app)).json()) as {
      actors: Array<{ restingPose?: string; sha256?: { glb?: string; restingPose?: string } }>;
    };
    expect(body.actors[0]?.restingPose).toContain("/built-bundle/files/a0pose");
    expect(body.actors[0]?.sha256?.restingPose).toBe(sha(readFileSync(snapshotPath(fixture, pin, fixture.files["restingPose"]!))));
    const slot = await app.request(body.actors[0]!.restingPose as string);
    expect(slot.status).toBe(200);
    expect(await slot.text()).toBe(readFileSync(snapshotPath(fixture, pin, fixture.files["restingPose"]!), "utf8"));
    // The motion service gets the same person and pose files the learner plays.
    const builtActor = createBuiltActorResolver({ persistence: sink, runsDir: fixture.runsDir });
    const served = await builtActor({ scenario: sink.stored(), actorId: ACTOR_ID });
    expect(served?.restingPose?.abs).toBe(snapshotPath(fixture, pin, fixture.files["restingPose"]!));
    // A damaged pose in the snapshot refuses learners, precisely for faculty.
    writeFileSync(snapshotPath(fixture, pin, fixture.files["restingPose"]!), "CORRUPTED!");
    const learner = await learnerGet(app);
    expect(learner.status).toBe(409);
    expect(await learner.json()).toEqual({ error: LEARNER_MESSAGE });
    const faculty = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`);
    const facultyBody = (await faculty.json()) as { reason: string };
    expect(facultyBody.reason).toBe("damaged_bundle");
  });

  it("serves a built person's 4K skin pack file by file, hash-checked like the other files", async () => {
    {
      const { app } = setup();
      await approveFour(app);
      const body = (await (await learnerGet(app)).json()) as { actors: Array<Record<string, unknown>> };
      expect(body.actors[0]).not.toHaveProperty("skinHigh");
      expect((await app.request(`/scenarios/${CASE_ID}/built-bundle/skin/a0/manifest.json`)).status).toBe(404);
    }
    const { fixture, sink, app } = setup({ skinHigh: true });
    await approveFour(app);
    const body = (await (await learnerGet(app)).json()) as { actors: Array<{ skinHigh?: string }> };
    const manifestUrl = body.actors[0]!.skinHigh!;
    expect(manifestUrl).toMatch(/\/built-bundle\/skin\/a0\/manifest\.json$/u);
    for (const [file, type] of [["manifest.json", "application/json"], ["albedo.webp", "image/webp"], ["normal.png", "image/png"], ["roughness.png", "image/png"]]) {
      const served = await app.request(manifestUrl.replace("manifest.json", file!));
      expect(served.status).toBe(200);
      expect(served.headers.get("content-type")).toBe(type);
      expect(await served.text()).toBe(`{"bytes":"${file}"}`);
    }
    for (const missing of ["skin/a0/other.png", "skin/a1/normal.png", "skin/a0/..%2F..%2Fbundle-v1.json"]) {
      expect((await app.request(`/scenarios/${CASE_ID}/built-bundle/${missing}`)).status).toBe(404);
    }
    writeFileSync(snapshotPath(fixture, pinFromSink(sink) as string, fixture.files["skinNormal"]!), "CORRUPTED!");
    const learner = await learnerGet(app);
    expect(learner.status).toBe(409);
    expect(await learner.json()).toEqual({ error: LEARNER_MESSAGE });
  });

  it("LAY2: a damaged plan file in the snapshot refuses learners (hash-checked like the other files)", async () => {
    const { fixture, sink, app } = setup({ layout: true });
    await approveFour(app);
    const pin = pinFromSink(sink) as string;
    writeFileSync(snapshotPath(fixture, pin, fixture.files["layoutPlan"]!), "CORRUPTED!");
    const learner = await learnerGet(app);
    expect(learner.status).toBe(409);
    expect(await learner.json()).toEqual({ error: LEARNER_MESSAGE });
    const faculty = await app.request(`/scenarios/${CASE_ID}/built-bundle?preview=faculty`);
    const facultyBody = (await faculty.json()) as { reason: string };
    expect(facultyBody.reason).toBe("damaged_bundle");
  });
});
