/**
 * Production factory station interfaces (Standard Schema V1 + JSON Schema).
 * `instrument` is a gate, not a production station card.
 *
 * ~standard.validate is the contract. jsonSchema.input/output list fields so
 * admin cards can be derived (V1 validate has no field inventory).
 */

export const PRODUCTION_STATION_IDS = [
  "body_param",
  "clothing_generate",
  "clothing_consume",
  "motion_retarget",
  "lip_sync",
  "room_generate",
  "equipment_generate",
  "staging",
  "dialogue_runtime",
  "lighting_design",
  "hair_editor",
  "hair_generate",
  "face_realism",
] as const;

export type ProductionStationId = (typeof PRODUCTION_STATION_IDS)[number];

/**
 * Standard Schema V1 result types, structurally matching the spec
 * (github.com/standard-schema/standard-schema, packages/spec/src/index.ts) without taking a
 * runtime dependency on it. @standard-schema/spec is a devDependency here and the conformance
 * test asserts assignability against the real interface, so drift is caught rather than assumed.
 *
 * MEASURED 2026-09-08 against the spec, three gaps this file previously had:
 *  - the success branch had no `issues?: undefined`, so the spec's documented consumption
 *    pattern `if (result.issues) { ... } else { result.value }` did NOT typecheck against it;
 *  - the result was not generic, so a consumer got Record<string, unknown> and no output type;
 *  - `~standard` carried no `types`, so StandardSchemaV1.InferOutput resolved to nothing.
 */
export type StandardIssue = {
  readonly message: string;
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined;
};

export type StandardSuccessResult<Output> = {
  readonly value: Output;
  /** A falsy `issues` is what the spec defines success as; a consumer branches on it. */
  readonly issues?: undefined;
};

export type StandardFailureResult = { readonly issues: ReadonlyArray<StandardIssue> };

export type StandardResult<Output = Record<string, unknown>> =
  | StandardSuccessResult<Output>
  | StandardFailureResult;

export type StationPropertySchema = {
  type: "string" | "number" | "boolean" | "object";
  description?: string;
  /** Closed value set for enum fields (F2: was dropped from the JSON schema). */
  enum?: readonly string[];
  /** Present only for vector3 fields: marks the object as {x,y,z}. A bare
   * "object" without format is a free-form payload (JSON edited). */
  format?: "vector3";
};

export type StationJsonSchema = {
  $schema: string;
  type: "object";
  additionalProperties: false;
  required: string[];
  properties: Record<string, StationPropertySchema>;
};

export type FactoryStationSchema<Output = Record<string, unknown>> = {
  stationId: ProductionStationId;
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: "openclinxr";
    /** The spec allows a narrower signature; options are accepted and ignored. */
    readonly validate: (value: unknown, options?: { readonly libraryOptions?: Record<string, unknown> | undefined }) => StandardResult<Output>;
    /**
     * Carries no runtime value — it exists so StandardSchemaV1.InferOutput<typeof schema>
     * resolves. A station's payload shape is described by jsonSchema.input at runtime, so the
     * static output type stays the record the validator returns.
     */
    readonly types?: { readonly input: unknown; readonly output: Output } | undefined;
  };
  jsonSchema: {
    input: (opts?: { target?: string }) => StationJsonSchema;
    output: (opts?: { target?: string }) => StationJsonSchema;
  };
};

type FieldDef = {
  type: "string" | "number" | "boolean" | "object" | "vector3" | "enum";
  description?: string;
  required?: boolean;
  nullable?: boolean;
  values?: readonly string[];
};

function defineStation(stationId: ProductionStationId, fields: Record<string, FieldDef>): FactoryStationSchema {
  const required = Object.entries(fields)
    .filter(([, def]) => def.required !== false)
    .map(([name]) => name);

  const properties: Record<string, StationPropertySchema> = {};
  for (const [name, def] of Object.entries(fields)) {
    const jsonType = def.type === "vector3" ? "object" : def.type === "enum" ? "string" : def.type;
    properties[name] = {
      type: jsonType,
      ...(def.type === "vector3" ? { format: "vector3" as const } : {}),
      ...(def.type === "enum" && def.values !== undefined ? { enum: [...def.values] } : {}),
      ...(def.description ? { description: def.description } : {}),
    };
  }

  const toJson = (target = "draft-2020-12"): StationJsonSchema => ({
    $schema: `https://json-schema.org/${target}/schema`,
    type: "object",
    additionalProperties: false,
    required,
    properties,
  });

  const validate = (value: unknown): StandardResult => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return { issues: [{ message: "expected object" }] };
    }
    const rec = value as Record<string, unknown>;
    const issues: StandardIssue[] = [];
    for (const name of required) {
      if (!(name in rec) || rec[name] === undefined) {
        issues.push({ message: `missing ${name}`, path: [name] });
      }
    }
    for (const [name, def] of Object.entries(fields)) {
      if (!(name in rec) || rec[name] === undefined) continue;
      if (rec[name] === null && def.nullable === true) continue;

      if (def.type === "vector3") {
        const vec = rec[name] as Record<string, unknown> | null;
        if (vec === null || typeof vec !== "object" || Array.isArray(vec)) {
          issues.push({ message: `${name} expected vector3 object`, path: [name] });
        } else {
          for (const comp of ["x", "y", "z"] as const) {
            if (!(comp in vec) || typeof vec[comp] !== "number") {
              issues.push({ message: `${name}.${comp} expected number`, path: [name, comp] });
            }
          }
        }
      } else if (def.type === "enum") {
        const val = rec[name];
        if (typeof val !== "string" || !def.values?.includes(val)) {
          issues.push({ message: `${name} unknown value`, path: [name] });
        }
      } else if (def.type === "object") {
        const val = rec[name];
        if (val === null || typeof val !== "object" || Array.isArray(val)) {
          issues.push({ message: `${name} expected object`, path: [name] });
        }
      } else {
        const got = typeof rec[name];
        if (got !== def.type) {
          issues.push({ message: `${name} expected ${def.type}`, path: [name] });
        }
      }
    }
    for (const name of Object.keys(rec)) {
      if (!(name in fields)) {
        issues.push({ message: `unknown ${name}`, path: [name] });
      }
    }
    if (issues.length > 0) return { issues };
    return { value: { ...rec } };
  };

  return {
    stationId,
    "~standard": { version: 1, vendor: "openclinxr", validate },
    jsonSchema: { input: (opts) => toJson(opts?.target), output: (opts) => toJson(opts?.target) },
  };
}

export const factoryStationSchemas: Record<ProductionStationId, FactoryStationSchema> = {
  body_param: defineStation("body_param", {
    actorId: { type: "string", required: true },
    ageYears: { type: "number", required: true },
    sex: { type: "string", required: true },
    heightCm: { type: "number", required: true },
    garmentLayers: { type: "string", required: true },
  }),
  clothing_generate: defineStation("clothing_generate", {
    actorId: { type: "string", required: true },
    garmentToken: { type: "string", required: true },
  }),
  clothing_consume: defineStation("clothing_consume", {
    actorId: { type: "string", required: true },
    mhcloPath: { type: "string", required: true },
    // Refit contract (pants-fit proof 2026-09-05). All optional; absent = legacy path.
    garmentSourceHash: { type: "string", required: false, description: "sha256 of the authored .mhclo" },
    bodyIdentity: { type: "string", required: false, description: "MPFB macro set id or materialized body asset id" },
    bindingTopologyId: { type: "string", required: false, description: "basemesh topology the .mhclo binding indexes" },
    licenseToken: { type: "string", required: false },
    licenseSource: { type: "string", required: false },
    // Per-actor body definition (2026-09-05). JSON string: { macros?, statureTargetM?, bodyAssetId? }.
    // Canonical source is the MPFB macro dict + stature target derived from the case-authored
    // phenotype (body_param/phenotype_macros.py); actor-casting/cast-asset-constants map
    // role->shipped GLB (artifacts, no params), so bodyAssetId is provenance only.
    // Absent = legacy default-body behavior.
    bodyDefinition: { type: "string", required: false, description: "JSON per-actor body definition (macros + stature target + body asset reference)" },
    // Authored-material assignment. Phenotype skin_tone key; absent/unknown = legacy Display colour + recorded reason.
    skinTone: { type: "string", required: false, description: "phenotype skin_tone for the body material" },
    // Rig-refit expansion: refit GLB + report -> rigged figure. All optional;
    // absent = legacy fit-only behavior.
    refitGlbPath: { type: "string", required: false, description: "unrigged refit GLB to rig" },
    refitReportPath: { type: "string", required: false, description: "refit station report JSON to extend" },
    clipSourceGlbPath: { type: "string", required: false, description: "optional rigged GLB whose clips ride by bone-name match" },
    topologyPreserved: { type: "boolean", required: false },
    uvPreserved: { type: "boolean", required: false },
    displacementMeanM: { type: "number", required: false },
    displacementMaxM: { type: "number", required: false },
    refusalReason: { type: "string", required: false, nullable: true, description: "null on success" },
  }),
  motion_retarget: defineStation("motion_retarget", {
    actorId: { type: "string", required: true },
    clipId: { type: "string", required: true },
  }),
  lip_sync: defineStation("lip_sync", {
    actorId: { type: "string", required: true },
    visemeBank: { type: "string", required: true },
  }),
  room_generate: defineStation("room_generate", {
    environmentId: { type: "string", required: true },
    infinigenPrompt: { type: "string", required: true },
    seed: { type: "number", required: true },
    layoutVariant: { type: "string", required: true, description: "schema-only field for card derivation" },
    // Opt-in fixed-footprint GENERATE payload. Both optional; absent = legacy
    // shape (workGlb already exists, bake/simplify only). The generic
    // "object" type above only checks "is an object" — the INTERNAL shape
    // (positive dims, closed doorWall enum) is enforced in planRoomGenerate.
    footprintMeters: { type: "object", required: false, description: "interior clear-floor target { width, depth, ceilingHeight } in meters" },
    door: { type: "object", required: false, description: "{ doorWall: '+x'|'-x'|'+y'|'-y', wallOffsetM, hingeSide (perpendicular axis to doorWall), widthM, heightM, style?: 'panel'|'glass_panel'|'louver'|'lite' }" },
    occlusionExcludes: { type: "object", required: false, description: "{ shellCornice?: boolean, shellCeiling?: boolean }: finish-removed shell the occlusion bake must not count as occluders (painted ceilings delete both)" },
  }),
  equipment_generate: defineStation("equipment_generate", {
    subjectId: { type: "string", required: true },
    packId: { type: "string", required: true },
    seed: { type: "number", required: true },
    remesh: { type: "boolean", required: true },
    viewCount: { type: "number", required: true },
    decimationTarget: { type: "number", required: true, description: "schema-only field for card derivation" },
    // Opt-in R5-BEST export treatment (MADR 0059 round 5b). Optional; absent = legacy path.
    exportTreatment: { type: "enum", values: ["r5-best"], required: false, description: "R5-BEST post-generation treatment" },
  }),
  staging: defineStation("staging", {
    actorId: { type: "string", required: true },
    // {x,y,z} in metres, SIGNED. Matches ScenarioSchema plantOffsetMeters
    // (shared-schemas/src/schemas.ts:235-241). A bare number is refused.
    plantOffsetMeters: { type: "vector3", required: false, description: "signed {x,y,z} offset in metres" },
    // closed union, matching the case (ActorPlacementSchema: stretcher|bed|exam_table|chair|none). A POSTURE ("supine") is refused.
    supportSurface: { type: "enum", values: ["stretcher", "bed", "exam_table", "chair", "none"], required: true },
  }),
  dialogue_runtime: defineStation("dialogue_runtime", {
    actorId: { type: "string", required: true },
    openingUtterance: { type: "string", required: true },
    policyId: { type: "string", required: true },
  }),
  lighting_design: defineStation("lighting_design", {
    // Room identity: environmentId (known shipped room) or roomGlbPath (.glb);
    // at least one required (refused at plan time, not schema time).
    environmentId: { type: "string", required: false, description: "known shipped room id" },
    roomGlbPath: { type: "string", required: false, description: "room GLB path (must end in .glb)" },
    // Deterministic JSON inputs (both required; parsed at plan time).
    // bboxJson: {minX,minY,minZ,maxX,maxY,maxZ} with max > min.
    bboxJson: { type: "string", required: true, description: "room bounding box JSON" },
    // castJson: non-empty [{actorId, position:[x,y,z]}].
    castJson: { type: "string", required: true, description: "cast positions JSON" },
    // Closed mood enum (plan-time refusal on unknown values): ed_exam_bright, clinic_day, evening_calm.
    // F2b: the choice list lives here, in the station schema, so the recipe
    // graph and the AI draft read the same closed set.
    mood: { type: "enum", values: ["ed_exam_bright", "clinic_day", "evening_calm"], required: true, description: "scenario mood (closed enum)" },
    seed: { type: "number", required: true },
  }),
  hair_editor: defineStation("hair_editor", {
    actorId: { type: "string", required: true },
    family: { type: "string", required: true },
    hairAsset: { type: "string", required: true },
    targetReadJson: { type: "string", required: true },
    round: { type: "number", required: true },
  }),
  hair_generate: defineStation("hair_generate", {
    actorId: { type: "string", required: true },
    glbPath: { type: "string", required: true, description: "actor humanoid GLB path (repo-relative or absolute)" },
    styleId: { type: "string", required: true, description: "hair style menu id; unknown ids are refused at plan time" },
    colour: { type: "string", required: true, description: "playbook colour name or #rrggbb hex" },
    seed: { type: "number", required: true, description: "nonnegative integer seed (checked at plan time)" },
    age: { type: "number", required: false, description: "actor age in years; when given, a style the menu withholds for this person is refused at plan time (without age only head size decides child/adult at run)" },
    sex: { type: "enum", values: ["female", "male"], required: false, description: "actor sex presentation; with age it picks the menu audience group (female|male)" },
    outDir: { type: "string", required: true, description: "groom output dir (hair.cxrhair, manifest.json, strand-hair.json)" },
    install: { type: "boolean", required: false, description: "also write the groom beside the GLB and update strand-hair.json there" },
  }),
  face_realism: defineStation("face_realism", {
    actorId: { type: "string", required: true },
    recordPath: { type: "string", required: true, description: "stored case-reference record (reference-set manifest); missing record is refused, never generated" },
    chainManifestPath: { type: "string", required: false, description: "skin chain manifest; absent = repo-default face-replay chain-manifest.json" },
    outDir: { type: "string", required: false, description: "replay output dir; absent = temp dir" },
  }),
};

export function productionStationIds(): ProductionStationId[] {
  return [...PRODUCTION_STATION_IDS];
}
