import type { ArgparseParam, RecipeStepDef } from "../types.js";

const outDirArg: ArgparseParam = {
  dest: "out_dir",
  flags: ["--out-dir"],
  positional: false,
  type: "path",
  required: false,
  default: null,
  choices: null,
  nargs: null,
  repeatable: false,
  help: "chain out dir; the recipe graph points it under {runDir}/room/{environmentId}",
};

/**
 * Room chain: runRoomChain (room_generate -> room_clinic_finish ->
 * lighting_design) over one registered environment recipe, via the
 * room-promote CLI. Params are the room_generate catalog input fields;
 * values come from the scenario (environmentId) and ROOM_CHAIN_RECIPES
 * (all live reads, no copied defaults). Only --environment/--seed/--out-dir
 * are emitted; the CLI re-reads the same recipe for everything else, so
 * omitting recipe defaults keeps the identical bake.
 */
export const roomChainStep: RecipeStepDef = {
  stepId: "room_chain",
  title: "Room chain (generate + clinic finish + lighting)",
  family: "room",
  tool: "tools/openclinxr/asset-pipeline/environment/room-promote-cli.ts",
  runKind: "node",
  bind: {
    environmentId: { from: "case", pointer: "$/environment/environmentId" },
    out_dir: { from: "output", name: "workdir" },
  },
  outputs: [
    { name: "workdir", kind: "dir", path: "{runDir}/room/{environmentId}" },
    { name: "glb", kind: "glb", path: "{runDir}/room/{environmentId}/{chainGlb}" },
    { name: "rig", kind: "json", path: "{runDir}/room/{environmentId}/ward-chain.lighting-rig.json" },
    { name: "report", kind: "json", path: "{runDir}/room/{environmentId}/ward-chain-report.json" },
  ],
  catalog: {
    stationId: "room_generate",
    flags: { environmentId: "--environment", seed: "--seed", out_dir: "--out-dir" },
    // F2b: the chain's lighting stage takes a closed mood and its finish
    // stage a closed preset; both ride the room node so a pick can set them.
    // G2-5d: compile sets noPromote on the saved-case route only, so a saved
    // case's room build writes only under its run folder; the shipped-cast
    // route keeps publishing to the runtime paths.
    extraArgs: [
      outDirArg,
      {
        dest: "noPromote",
        flags: ["--no-promote"],
        positional: false,
        type: "boolean",
        required: false,
        default: null,
        choices: null,
        nargs: null,
        repeatable: false,
        help: "saved-case route: build into the run folder only, never publish runtime files",
      },
      {
        dest: "lightingMood",
        flags: ["--lighting-mood"],
        positional: false,
        type: "string",
        required: false,
        default: null,
        choices: ["ed_exam_bright", "clinic_day", "evening_calm"],
        nargs: null,
        repeatable: false,
        help: "lighting_design mood for this room (closed enum)",
      },
      {
        dest: "finishPreset",
        flags: ["--finish-preset"],
        positional: false,
        type: "string",
        required: false,
        default: null,
        choices: ["peds_calm", "clinic_day", "evening_calm", "ward_photo"],
        nargs: null,
        repeatable: false,
        help: "room_clinic_finish decorative preset for this room (closed enum)",
      },
      // LAY2: the saved case's room-layout plan drives size + door. Compile
      // binds these from the plan (saved cases only); absent = the recipe's
      // fixed room, byte-identical to today. Only size/door ride here — a
      // chair move that changes neither leaves this command (and the stage
      // cache) untouched.
      {
        dest: "widthM", flags: ["--width-m"], positional: false, type: "number",
        required: false, default: null, choices: null, nargs: null, repeatable: false,
        help: "planned interior width in metres (standard size)",
      },
      {
        dest: "depthM", flags: ["--depth-m"], positional: false, type: "number",
        required: false, default: null, choices: null, nargs: null, repeatable: false,
        help: "planned interior depth in metres (standard size)",
      },
      {
        dest: "doorHingeX", flags: ["--door-hinge-x-m"], positional: false, type: "number",
        required: false, default: null, choices: null, nargs: null, repeatable: false,
        help: "planned door west-edge position, metres from the west wall",
      },
      {
        dest: "doorWidthM", flags: ["--door-width-m"], positional: false, type: "number",
        required: false, default: null, choices: null, nargs: null, repeatable: false,
        help: "planned door opening width in metres",
      },
      {
        dest: "layoutRefusal", flags: ["--layout-refusal"], positional: false, type: "string",
        required: false, default: null, choices: null, nargs: null, repeatable: false,
        help: "refused plan sentence: the room build fails with it and builds nothing",
      },
    ],
  },
};
