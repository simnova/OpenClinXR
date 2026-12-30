/** Built-bundle play resolution: layout parse + play decision (split from built-bundle-play.ts). */

export type BuiltBundleActorManifest = {
  actorId: string;
  role?: string | undefined;
  displayName?: string | undefined;
  glb: string;
  lodCatalog?: string | undefined;
  hairIndex?: string | undefined;
  hairGroom?: string | undefined;
  /** PHY9: settled resting-pose JSON slot (absent = typed pose rules). */
  restingPose?: string | undefined;
  skinHigh?: string | undefined;
  sha256?: { glb?: string | undefined; restingPose?: string | undefined } | undefined;
};

/**
 * LAY2: the served room layout (runtime coordinates), as the REST built
 * bundle sends it. Structural mirror of the server's ServedLayout; entries
 * with non-finite numbers are dropped at parse, never guessed.
 */
export type BuiltLayout = {
  supports: Array<{
    actorId?: string | undefined;
    glbFileName: string;
    fixtureSlotId: string;
    position: { x: number; z: number };
    headingRadians: number;
    footprintMeters: { w: number; d: number };
    deckTopYMeters?: number | undefined;
    seatHeightMeters?: number | undefined;
  }>;
  actors: Array<{
    actorId: string;
    posture: "standing" | "seated" | "supine";
    position: { x: number; z: number };
    headingRadians: number;
    supportInstanceId?: string | undefined;
  }>;
  equipment: Array<{
    equipmentId: string;
    position: { x: number; z: number };
    headingRadians: number;
    label: string;
  }>;
  wallFixtures: Array<{
    name: string;
    wall: "north" | "south" | "west" | "east";
    centre: { x: number; y: number; z: number };
    lengthM: number;
  }>;
  learnerStart?: { position: { x: number; y: number; z: number }; lookAt: { x: number; y: number; z: number } } | undefined;
};

export type BuiltBundleManifestBody =
  | {
      play: "built";
      bundleIdentity: string;
      version?: number | undefined;
      actors: BuiltBundleActorManifest[];
      room: { glb: string; rig?: string | undefined } | null;
      equipment: Array<{ equipmentId: string; glb: string }>;
      layout?: unknown;
    }
  | { play: "shipped" }
  | { play: "refused"; reason?: string | undefined; error?: string | undefined; message?: string | undefined }
  | {
      play: "refused_preview";
      reason?: string | undefined;
      message?: string | undefined;
      error?: string | undefined;
      bundleIdentity?: string | undefined;
      actors?: Array<{ actorId: string; role?: string | undefined; ok?: boolean | undefined }> | undefined;
      room?: unknown;
      equipment?: unknown;
    };

export type BuiltBundlePlay =
  | { kind: "shipped" }
  | { kind: "refused"; reason: string; message: string; preview?: boolean | undefined }
  | {
      kind: "built";
      bundleIdentity: string;
      version: number;
      actors: Array<{
        actorId: string;
        role: string;
        displayName?: string | undefined;
        glb: string;
        lodCatalog?: string | undefined;
        hairIndex?: string | undefined;
        hairGroom?: string | undefined;
        restingPose?: string | undefined;
        skinHigh?: string | undefined;
        glbSha256?: string | undefined;
      }>;
      room: { glb: string; rig?: string | undefined };
      equipment: Array<{ equipmentId: string; glb: string }>;
      layout?: BuiltLayout | undefined;
    };

export const REFUSAL_FALLBACK =
  "This case has no built patient and room yet. Build the patient and room, then it can be played.";

/** The only words a learner ever sees for a refused built case (P1 point 3). */
export const LEARNER_REFUSAL_MESSAGE = "This case is not ready yet. Ask your faculty.";

function absolutize(url: string, apiBaseUrl: string): string {
  if (/^https?:\/\//u.test(url)) return url;
  return `${apiBaseUrl.replace(/\/$/u, "")}${url.startsWith("/") ? url : `/${url}`}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function xzOf(value: unknown): { x: number; z: number } | undefined {
  if (!isRecord(value)) return undefined;
  const x = finiteNumber(value["x"]);
  const z = finiteNumber(value["z"]);
  return x === undefined || z === undefined ? undefined : { x, z };
}

function xyzOf(value: unknown): { x: number; y: number; z: number } | undefined {
  if (!isRecord(value)) return undefined;
  const x = finiteNumber(value["x"]);
  const y = finiteNumber(value["y"]);
  const z = finiteNumber(value["z"]);
  return x === undefined || y === undefined || z === undefined ? undefined : { x, y, z };
}

/** Fold the server's layout object into typed entries; malformed entries drop, absent layout stays absent. */
export function parseBuiltLayout(value: unknown): BuiltLayout | undefined {
  if (!isRecord(value)) return undefined;
  const supports: BuiltLayout["supports"] = [];
  for (const row of Array.isArray(value["supports"]) ? value["supports"] : []) {
    if (!isRecord(row)) continue;
    const position = xzOf(row["position"]);
    const headingRadians = finiteNumber(row["headingRadians"]);
    const footprintRaw = isRecord(row["footprintMeters"]) ? row["footprintMeters"] : undefined;
    const footprintW = footprintRaw !== undefined ? finiteNumber(footprintRaw["w"]) : undefined;
    const footprintD = footprintRaw !== undefined ? finiteNumber(footprintRaw["d"]) : undefined;
    if (
      typeof row["glbFileName"] !== "string" || typeof row["fixtureSlotId"] !== "string"
      || position === undefined || headingRadians === undefined || footprintW === undefined || footprintD === undefined
    ) continue;
    supports.push({
      ...(typeof row["actorId"] === "string" ? { actorId: row["actorId"] } : {}),
      glbFileName: row["glbFileName"],
      fixtureSlotId: row["fixtureSlotId"],
      position,
      headingRadians,
      footprintMeters: { w: footprintW, d: footprintD },
      ...(finiteNumber(row["deckTopYMeters"]) !== undefined ? { deckTopYMeters: finiteNumber(row["deckTopYMeters"]) } : {}),
      ...(finiteNumber(row["seatHeightMeters"]) !== undefined ? { seatHeightMeters: finiteNumber(row["seatHeightMeters"]) } : {}),
    });
  }
  const actors: BuiltLayout["actors"] = [];
  for (const row of Array.isArray(value["actors"]) ? value["actors"] : []) {
    if (!isRecord(row)) continue;
    const position = xzOf(row["position"]);
    const headingRadians = finiteNumber(row["headingRadians"]);
    if (
      typeof row["actorId"] !== "string" || position === undefined || headingRadians === undefined
      || (row["posture"] !== "standing" && row["posture"] !== "seated" && row["posture"] !== "supine")
    ) continue;
    actors.push({
      actorId: row["actorId"],
      posture: row["posture"],
      position,
      headingRadians,
      ...(typeof row["supportInstanceId"] === "string" ? { supportInstanceId: row["supportInstanceId"] } : {}),
    });
  }
  const equipment: BuiltLayout["equipment"] = [];
  for (const row of Array.isArray(value["equipment"]) ? value["equipment"] : []) {
    if (!isRecord(row)) continue;
    const position = xzOf(row["position"]);
    const headingRadians = finiteNumber(row["headingRadians"]);
    if (typeof row["equipmentId"] !== "string" || position === undefined || headingRadians === undefined) continue;
    equipment.push({
      equipmentId: row["equipmentId"],
      position,
      headingRadians,
      label: typeof row["label"] === "string" ? row["label"] : row["equipmentId"],
    });
  }
  const wallFixtures: BuiltLayout["wallFixtures"] = [];
  for (const row of Array.isArray(value["wallFixtures"]) ? value["wallFixtures"] : []) {
    if (!isRecord(row)) continue;
    const centre = xyzOf(row["centre"]);
    const lengthM = finiteNumber(row["lengthM"]);
    if (
      typeof row["name"] !== "string" || centre === undefined || lengthM === undefined
      || (row["wall"] !== "north" && row["wall"] !== "south" && row["wall"] !== "west" && row["wall"] !== "east")
    ) continue;
    wallFixtures.push({ name: row["name"], wall: row["wall"], centre, lengthM });
  }
  const learnerStartRaw = isRecord(value["learnerStart"]) ? value["learnerStart"] : undefined;
  const learnerPosition = learnerStartRaw !== undefined ? xyzOf(learnerStartRaw["position"]) : undefined;
  const learnerLookAt = learnerStartRaw !== undefined ? xyzOf(learnerStartRaw["lookAt"]) : undefined;
  return {
    supports,
    actors,
    equipment,
    wallFixtures,
    ...(learnerPosition !== undefined && learnerLookAt !== undefined
      ? { learnerStart: { position: learnerPosition, lookAt: learnerLookAt } }
      : {}),
  };
}

/** Fold a server built-bundle answer into the client's play decision. */
export function resolveBuiltBundlePlay(
  body: unknown,
  input: { apiBaseUrl: string; caseId: string },
): BuiltBundlePlay {
  if (!isRecord(body) || typeof body["play"] !== "string") {
    // A learner refusal arrives as a plain 409 {error, reason} with no play
    // field — its words are the refusal, verbatim.
    if (isRecord(body) && typeof body["error"] === "string" && body["error"].length > 0) {
      return {
        kind: "refused",
        reason: typeof body["reason"] === "string" ? body["reason"] : "damaged_bundle",
        message: body["error"],
      };
    }
    return { kind: "refused", reason: "damaged_bundle", message: REFUSAL_FALLBACK };
  }
  if (body["play"] === "shipped") return { kind: "shipped" };
  if (body["play"] === "refused" || body["play"] === "refused_preview") {
    const message =
      (typeof body["message"] === "string" && body["message"]) ||
      (typeof body["error"] === "string" && body["error"]) ||
      REFUSAL_FALLBACK;
    return {
      kind: "refused",
      reason: typeof body["reason"] === "string" ? body["reason"] : "missing_bundle",
      message,
      // Only a server `refused_preview` answer honours the faculty flag;
      // a learner 409 body folded above stays a learner refusal.
      preview: body["play"] === "refused_preview",
    };
  }
  if (body["play"] !== "built" || !Array.isArray(body["actors"]) || typeof body["bundleIdentity"] !== "string") {
    return { kind: "refused", reason: "damaged_bundle", message: REFUSAL_FALLBACK };
  }
  type PlayActor = Extract<BuiltBundlePlay, { kind: "built" }>["actors"][number];
  const actors: PlayActor[] = body["actors"]
    .filter(isRecord)
    .filter((a) => typeof a["actorId"] === "string" && typeof a["glb"] === "string")
    .map((a): PlayActor => ({
      actorId: a["actorId"] as string,
      role: typeof a["role"] === "string" ? a["role"] : "other",
      ...(typeof a["displayName"] === "string" && a["displayName"].trim() !== "" ? { displayName: a["displayName"] } : {}),
      glb: absolutize(a["glb"] as string, input.apiBaseUrl),
      ...(typeof a["lodCatalog"] === "string" ? { lodCatalog: absolutize(a["lodCatalog"], input.apiBaseUrl) } : {}),
      ...(typeof a["hairIndex"] === "string" ? { hairIndex: absolutize(a["hairIndex"], input.apiBaseUrl) } : {}),
      ...(typeof a["hairGroom"] === "string" ? { hairGroom: absolutize(a["hairGroom"], input.apiBaseUrl) } : {}),
      ...(typeof a["restingPose"] === "string" ? { restingPose: absolutize(a["restingPose"], input.apiBaseUrl) } : {}),
      ...(typeof a["skinHigh"] === "string" ? { skinHigh: absolutize(a["skinHigh"], input.apiBaseUrl) } : {}),
      ...(isRecord(a["sha256"]) && typeof a["sha256"]["glb"] === "string" ? { glbSha256: a["sha256"]["glb"] } : {}),
    }));
  const room = isRecord(body["room"]) && typeof body["room"]["glb"] === "string" ? body["room"] : null;
  if (actors.length === 0 || room === null) {
    return { kind: "refused", reason: "damaged_bundle", message: REFUSAL_FALLBACK };
  }
  const equipment = (Array.isArray(body["equipment"]) ? body["equipment"] : [])
    .filter(isRecord)
    .filter((e) => typeof e["equipmentId"] === "string" && typeof e["glb"] === "string")
    .map((e) => ({ equipmentId: e["equipmentId"] as string, glb: absolutize(e["glb"] as string, input.apiBaseUrl) }));
  const layout = parseBuiltLayout(body["layout"]);
  return {
    kind: "built",
    bundleIdentity: body["bundleIdentity"],
    version: typeof body["version"] === "number" ? body["version"] : 1,
    actors,
    room: {
      glb: absolutize(room["glb"] as string, input.apiBaseUrl),
      ...(typeof room["rig"] === "string" ? { rig: absolutize(room["rig"], input.apiBaseUrl) } : {}),
    },
    equipment,
    ...(layout !== undefined ? { layout } : {}),
  };
}
