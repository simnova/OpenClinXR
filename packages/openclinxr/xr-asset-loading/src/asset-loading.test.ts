import { Bone, BoxGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, Skeleton, SkinnedMesh } from "three";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rebindHeadLockedTeeth } from "@xr-asset-loading-lib/lod-swap";
import { type AssetLoadingContext, addRoleSpecificHumanoidVisuals, loadGeneratedEquipmentIntoSceneSlot, runtimeHumanoidVariantAssetPath, selectedHumanoidSourceComparator, tintGeneratedSceneMaterials } from "@openclinxr/xr-asset-loading";

type LoadSceneSlotOptions = Parameters<typeof loadGeneratedEquipmentIntoSceneSlot>[2];

const loadCallbacks: Array<(gltf: { scene: Group; animations: never[] }) => void> = [];
const loadErrorCallbacks: Array<(error: unknown) => void> = [];

vi.mock("three/addons/loaders/GLTFLoader.js", () => ({
  GLTFLoader: class {
    setMeshoptDecoder(): void {}
    load(
      _url: string,
      onLoad: (gltf: { scene: Group; animations: never[] }) => void,
      _onProgress: unknown,
      onError?: (error: unknown) => void,
    ): void {
      loadCallbacks.push(onLoad);
      loadErrorCallbacks.push(onError ?? (() => undefined));
    }
  },
}));

vi.mock("three/addons/libs/meshopt_decoder.module.js", () => ({
  MeshoptDecoder: {},
}));

function stubContext(overrides: Partial<AssetLoadingContext> = {}): AssetLoadingContext {
  const recorded: Array<{ actorId: string; cueId: string; sceneObjectName: string }> = [];
  return {
    scenarioId: () => "ed_chest_pain_priority_v1",
    encounterBundle: () => ({}) as AssetLoadingContext["encounterBundle"] extends () => infer T ? T : never,
    scenarioTheme: () => ({
      backgroundColor: 0x151b22,
      floorColor: 0x59636b,
      panelBackground: "#f1f5f9",
      panelAccent: "#dc2626",
      reusedAssetAccentColor: 0xdc2626,
    }),
    sceneObjectPrefix: () => "openclinxr.ed_chest_pain_priority_v1",
    runtimeActorRole: (actorId: string) => (actorId === "patient" ? "patient" : "nurse"),
    runtimePatientActorId: () => "patient",
    runtimeClinicalTeamActorId: () => "nurse",
    runtimeFamilyActorId: () => "family",
    isPediatricAsthmaScenario: () => false,
    selectedCaptureMode: () => "",
    selectedHumanoidSourceComparator: () => null,
    shouldShowAffordanceMarkers: () => false,
    shouldUseCleanSourceComparatorCapture: () => false,
    isEdBayVisibleComparatorCapture: () => false,
    shouldShowComparatorDebugFaceCues: () => false,
    isMouthGazePoseReviewCaptureMode: () => false,
    isCaptureShadowPath: () => false,
    isRealGarmentSleeveDeformCapture: () => false,
    recordBootPhase: () => {},
    roleCueEvidence: () => ({ scenarioId: "ed_chest_pain_priority_v1", runtimeActorRole: () => undefined }),
    pediatricEvidence: () => ({ scenarioId: "ed_chest_pain_priority_v1" }),
    pediatricEquipment: () => ({ scenarioObjectPrefix: "openclinxr.ed", isPediatricScenario: () => false }),
    humanoidCues: () => ({ scenarioObjectPrefix: "openclinxr.ed", shouldShowAffordanceMarkers: () => false }),
    clinicalPanel: () => ({
      clinicalPanelObjectName: "panel",
      evidenceStore: new Map(),
      clinicalPanelLines: () => [],
      buildTextPanelEvidence: () => {
        throw new Error("not used in asset-loading tests");
      },
    }),
    createReadablePanel: () => ({ mesh: new Mesh() }) as never,
    recordRoleDistinctCue: (actorId, cueId, sceneObjectName) => {
      recorded.push({ actorId, cueId, sceneObjectName });
    },
    recordPediatricEquipmentCue: () => {},
    addPediatricEquipmentCues: () => {},
    sourceProvenanceForPath: () => undefined,
    resolveCastPath: (input) => input.fallbackPath,
    normalizeEquipmentMount: (equipment) => equipment,
    prepareEnvironmentShell: () => ({}),
    animationSlots: () => [],
    pushAnimationSlot: () => {},
    setAnimationSlotByActor: () => {},
    setActorSlotByActor: () => {},
    registerTouchRegions: () => {},
    triggerDialogue: () => {},
    dialogueText: () => ({ line: "", initial: "" }),
    visemeUtterance: () => "",
    schedulePedsPlaybackIfReady: () => {},
    touchResponseClipNames: () => [],
    roleClipNames: () => [],
    gazeProbeClipNames: () => [],
    morphTargetsNeutralized: () => {},
    realGarmentSurfaces: () => null,
    sleeveDeformCue: () => undefined,
    suppressOverlaysForComparator: () => {},
    faceReviewCues: () => {},
    frameCaptureOnNamedActor: () => {},
    comparatorSubjectActorId: () => "patient",
    recordEdBayCameraPose: () => {},
    resolveEffectiveVerticalOffset: () => 0,
    resolvePosture: () => "standing",
    activeEnvironmentId: () => "ed_exam_bay_v1",
    applyPosture: () => {},
    applySupine: () => {},
    applyClinicalIdle: () => {},
    applyRolePosture: () => {},
    applyRoleWardrobeCue: () => {},
    tintSceneMaterials: () => {},
    clinicalIdleClipPresent: () => false,
    seatedClipPlayable: () => false,
    translationBoneNames: () => [],
    plantSeatedPelvis: () => ({ deltaY: 0, pelvisBefore: 0 }),
    seatedChairHeight: () => 0.45,
    findStretcherInScene: () => null,
    applyAndPlantSupineDeck: () => {},
    stretcherDeckTopWorldY: () => 0.8,
    humanoidDialogueDurationMs: () => 1000,
    createEmotionState: () => ({
      currentEmotion: "neutral",
      targetEmotion: "neutral",
      weights: { mouthOpen: 0, browConcern: 0, cheekTension: 0 },
      targetWeights: { mouthOpen: 0, browConcern: 0, cheekTension: 0 },
      transitionStartedAtMs: 0,
      transitionDurationMs: 0,
    }),
    affordanceMarker: () => new Group() as never,
    detailCues: () => new Group(),
    collisionCues: () => new Group(),
    mouthCue: () => new Group() as never,
    gazeCue: () => new Group() as never,
    eyeFocusCue: () => new Group(),
    expressionCue: () => new Group(),
    recordSceneAsset: () => {},
    affordanceCueIds: (_assetId, cueIds) => cueIds,
    shouldSuppressEquipmentModel: () => false,
    shouldShowPrimitiveFallbacks: () => false,
    refreshEquipmentMountEvidence: () => {},
    applyEquipmentTraceVisuals: () => {},
    environmentStatePresent: () => false,
    rolePostureContext: () => ({
      actorRole: () => undefined,
      isPatient: () => false,
      isClinicalTeam: () => false,
      isFamily: () => false,
      isPediatricAsthmaScenario: () => false,
      scenarioId: "ed_chest_pain_priority_v1",
    }),
    seedMouthGazeGarmentGeometry: () => {},
    markActorCastShadow: () => {},
    clinicalTouchScenario: () => undefined,
    selectedScenarioId: () => "ed_chest_pain_priority_v1",
    scenarioForId: () => undefined,
    actorMetadataRoleClipNames: () => [],
    registerEquipmentSlot: () => {},
    ...overrides,
  };
}

describe("xr-asset-loading", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { search: "" } } as never);
    vi.stubGlobal("performance", { now: () => 100 } as never);
  });

  it("reads the comparator from the query string", () => {
    vi.stubGlobal("window", { location: { search: "?humanoidSourceComparator=peds_anny_real_garment_patient" } } as never);
    expect(selectedHumanoidSourceComparator()).toBe("peds_anny_real_garment_patient");
    vi.stubGlobal("window", { location: { search: "?humanoidSourceComparator=nope" } } as never);
    expect(selectedHumanoidSourceComparator()).toBeNull();
  });

  it("routes the default cast through the cast SSOT", () => {
    const ctx = stubContext();
    expect(runtimeHumanoidVariantAssetPath(ctx, "nurse", "/fallback.glb")).toBe("/fallback.glb");
  });

  it("hides procedural role cues for generated GLB normal runtime", () => {
    // Reached through the published role-visuals entry: generated_glb hides
    // procedural cues behind its policy stamp; primitive_fallback adds them.
    const ctx = stubContext();
    const generated = new Group();
    addRoleSpecificHumanoidVisuals(ctx, generated, "patient", "generated_glb");
    expect(generated.userData["openClinXrProceduralRoleCuePolicy"]).toBe(
      "hidden_for_generated_glb_normal_runtime_to_keep_encounter_view_clean_and_asset_driven",
    );
    const primitive = new Group();
    addRoleSpecificHumanoidVisuals(ctx, primitive, "patient", "primitive_fallback");
    expect(primitive.children.length).toBeGreaterThan(3);
  });

  it("attaches patient role visuals without affordance markers", () => {
    const ctx = stubContext({ shouldShowAffordanceMarkers: () => true });
    const humanoid = new Group();
    addRoleSpecificHumanoidVisuals(ctx, humanoid, "patient");
    expect(humanoid.children.length).toBeGreaterThan(3);
  });

  it("attaches identity variant metadata without readiness claims", () => {
    const ctx = stubContext();
    const humanoid = new Group();
    addRoleSpecificHumanoidVisuals(ctx, humanoid, "patient");
    expect((humanoid.userData as Record<string, unknown>)["openClinXrActorSpecificIdentityVariantCue"]).toBeDefined();
  });

  it("adds scenario patient cues only for known scenarios", () => {
    // Reached through the published role-visuals entry (affordance markers
    // on, so procedural role cues show): the ob patient/clinical scenario
    // cues are among the children added for each role.
    const ctx = stubContext({
      scenarioId: () => "ob_headache_preeclampsia_triage_v1",
      shouldShowAffordanceMarkers: () => true,
    });
    const humanoid = new Group();
    addRoleSpecificHumanoidVisuals(ctx, humanoid, "patient");
    expect(humanoid.children.some((child) => child.name.includes("ob-pregnancy-abdomen-silhouette-cue"))).toBe(true);
    const afterPatient = humanoid.children.length;
    addRoleSpecificHumanoidVisuals(ctx, humanoid, "nurse");
    addRoleSpecificHumanoidVisuals(ctx, humanoid, "family");
    expect(humanoid.children.length).toBeGreaterThan(afterPatient);
  });

  it("hides semantic role overlays unless affordance markers show", () => {
    const ctx = stubContext();
    const humanoid = new Group();
    addRoleSpecificHumanoidVisuals(ctx, humanoid, "patient", "primitive_fallback");
    const cue = humanoid.children.find((child) =>
      child.name.endsWith("pediatric-patient-left-arm-hunched-breathing-pose-cue"));
    expect(cue, "patient arm cue attached").toBeDefined();
    expect(cue?.userData["openClinXrRolePoseCueId"]).toBe("pediatric_patient_left_arm_hunched_breathing_pose_cue");
    expect(cue?.visible).toBe(false);
  });

  it("tints cloned materials without mutating the source", () => {
    // Reached through the published scene tint: the mesh's material is
    // replaced by a clone, leaving the source material object untouched.
    const material = new MeshStandardMaterial({ color: 0xffffff });
    const mesh = new Mesh(new BoxGeometry(0.1, 0.1, 0.1), material);
    const group = new Group();
    group.add(mesh);
    tintGeneratedSceneMaterials(group, 0x000000);
    expect(mesh.material).not.toBe(material);
    const empty = new Group();
    tintGeneratedSceneMaterials(empty, 0xff0000);
    expect(empty.children.length).toBe(0);
  });
});

function buildHeadLockedTeeth(): { root: Group; mesh: SkinnedMesh } {
  const head = new Bone();
  head.name = "head";
  const jaw = new Bone();
  jaw.name = "jaw";
  head.add(jaw);
  const mesh = new SkinnedMesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
  mesh.name = "teeth_mesh";
  const pos = mesh.geometry.attributes["position"];
  if (!pos) throw new Error("box has no position");
  pos.setY(0, 1);
  pos.setY(1, 0.5);
  pos.setY(2, -0.5);
  pos.setY(3, -1);
  const count = pos.count;
  const si = new Float32Array(count * 4);
  const sw = new Float32Array(count * 4);
  for (let v = 0; v < count; v += 1) {
    si[v * 4] = 0;
    sw[v * 4] = 1;
  }
  mesh.geometry.setAttribute("skinIndex", new Float32BufferAttribute(si, 4));
  mesh.geometry.setAttribute("skinWeight", new Float32BufferAttribute(sw, 4));
  mesh.add(head);
  mesh.bind(new Skeleton([head, jaw]));
  const root = new Group();
  root.add(mesh);
  return { root, mesh };
}

function strongestJoint(mesh: SkinnedMesh, v: number): number {
  const si = mesh.geometry.attributes["skinIndex"];
  const sw = mesh.geometry.attributes["skinWeight"];
  if (!si || !sw) throw new Error("missing skin attributes");
  let bi = si.getX(v);
  let bw = sw.getX(v);
  if (sw.getY(v) > bw) { bi = si.getY(v); bw = sw.getY(v); }
  if (sw.getZ(v) > bw) { bi = si.getZ(v); bw = sw.getZ(v); }
  if (sw.getW(v) > bw) bi = si.getW(v);
  return bi;
}

describe("rebindHeadLockedTeeth", () => {
  it("moves the lower half onto the jaw and keeps the upper on head", () => {
    const { root, mesh } = buildHeadLockedTeeth();
    const pos = mesh.geometry.attributes["position"];
    if (!pos) throw new Error("box has no position");
    const ys = [...Array(pos.count).keys()].map((v) => pos.getY(v)).sort((a, b) => a - b);
    const median = ys[Math.floor(pos.count / 2)] ?? 0;
    const lower = [0, 1, 2, 3].filter((v) => pos.getY(v) < median);
    const upper = [0, 1, 2, 3].filter((v) => pos.getY(v) >= median);
    expect(lower.length).toBe(2);
    rebindHeadLockedTeeth(root);
    for (const v of lower) expect(mesh.skeleton.bones[strongestJoint(mesh, v)]?.name).toBe("jaw");
    for (const v of upper) expect(mesh.skeleton.bones[strongestJoint(mesh, v)]?.name).toBe("head");
    rebindHeadLockedTeeth(root);
    for (const v of upper) expect(mesh.skeleton.bones[strongestJoint(mesh, v)]?.name).toBe("head");
  });
});

describe("loadGeneratedEquipmentIntoSceneSlot normalize-before-marker order", () => {
  it("normalizes the GLB body before the affordance marker is attached", () => {
    loadCallbacks.length = 0;
    const seenChildCounts: number[] = [];
    let markerPresentAtNormalize = false;
    let bodyMeshPresentAtNormalize = false;
    let bodyMeshRef: Mesh | null = null;
    const ctx = stubContext({
      normalizeEquipmentMount: (equipment: Group) => {
        seenChildCounts.push(equipment.children.length);
        markerPresentAtNormalize = equipment.children.some(
          (child) => typeof (child.userData as Record<string, unknown>)["openClinXrAffordanceCueId"] === "string",
        );
        bodyMeshPresentAtNormalize =
          bodyMeshRef !== null && equipment.children.includes(bodyMeshRef);
        const wrapper = new Group();
        wrapper.name = "synthetic_mount_fixture";
        const stand = new Group();
        stand.name = "synthetic_stand_fixture";
        wrapper.add(equipment);
        wrapper.add(stand);
        return wrapper;
      },
      affordanceMarker: (cueId: string) => {
        const marker = new Mesh(new BoxGeometry(0.02, 0.02, 0.02), new MeshStandardMaterial({ color: 0x35d39b }));
        (marker.userData as Record<string, unknown>)["openClinXrAffordanceCueId"] = cueId;
        return marker;
      },
    });
    const sceneSlot = new Group();
    sceneSlot.position.y = 0;
    (sceneSlot.userData as Record<string, unknown>)["openClinXrEquipmentId"] = "bedside_monitor_equipment";
    const options: LoadSceneSlotOptions = {
      assetId: "bedside_monitor_equipment",
      assetPath: "/bedside-monitor-generated.glb",
      objectName: "bedside_monitor",
    };
    loadGeneratedEquipmentIntoSceneSlot(ctx, sceneSlot, options);
    expect(loadCallbacks.length).toBe(1);
    const body = new Group();
    body.name = "bedside_monitor";
    const bodyMesh = new Mesh(new BoxGeometry(0.38, 0.3, 0.22), new MeshStandardMaterial({ color: 0xffffff }));
    bodyMesh.position.y = 0.042 + 0.15;
    bodyMeshRef = bodyMesh;
    body.add(bodyMesh);
    loadCallbacks[0]?.({ scene: body, animations: [] });
    expect(seenChildCounts).toEqual([1]);
    expect(markerPresentAtNormalize).toBe(false);
    expect(bodyMeshPresentAtNormalize).toBe(true);
    const wrapper = sceneSlot.children.find((child) => child.name === "synthetic_mount_fixture") as Group | undefined;
    expect(wrapper).toBeDefined();
    if (wrapper === undefined) throw new Error("mounted wrapper missing");
    const original = wrapper.children.find((child) => child.name === "bedside_monitor") as Group | undefined;
    expect(original).toBeDefined();
    if (original === undefined) throw new Error("original equipment missing from wrapper");
    expect(original.children.includes(bodyMeshRef)).toBe(true);
    const marker = original.children.find(
      (child) => typeof (child.userData as Record<string, unknown>)["openClinXrAffordanceCueId"] === "string",
    );
    expect(marker).toBeInstanceOf(Mesh);
    expect(marker?.parent).toBe(original);
  });

  it("a failed bundle equipment load stops through the built-bundle failure callback and does not restore the primitive stand-in", () => {
    loadCallbacks.length = 0;
    loadErrorCallbacks.length = 0;
    const failures: Array<Record<string, unknown>> = [];
    const ctx = stubContext({
      onBuiltBundleAssetFailed: (info) => {
        failures.push(info as Record<string, unknown>);
      },
    });
    const sceneSlot = new Group();
    const primitive = new Mesh(new BoxGeometry(0.4, 0.4, 0.4));
    primitive.name = "primitive_stand_in";
    sceneSlot.add(primitive);
    loadGeneratedEquipmentIntoSceneSlot(ctx, sceneSlot, {
      assetId: "built_equipment_0",
      assetPath: "http://127.0.0.1:3100/scenarios/f4_built_case_v1/built-bundle/files/e0glb",
      objectName: "built_equipment_0",
    });
    expect(loadErrorCallbacks).toHaveLength(1);
    loadErrorCallbacks[0]?.(new Error("hash mismatch 409"));
    expect(failures).toEqual([
      expect.objectContaining({ kind: "equipment", equipmentId: "built_equipment_0" }),
    ]);
    expect(primitive.visible).toBe(false);
  });

  it("a failed shipped equipment load does not fire the built-bundle callback", () => {
    loadCallbacks.length = 0;
    loadErrorCallbacks.length = 0;
    const failures: Array<Record<string, unknown>> = [];
    const ctx = stubContext({
      onBuiltBundleAssetFailed: (info) => {
        failures.push(info as Record<string, unknown>);
      },
    });
    const sceneSlot = new Group();
    loadGeneratedEquipmentIntoSceneSlot(ctx, sceneSlot, {
      assetId: "ecg_cart_equipment",
      assetPath: "/xr-assets/medical-equipment/ecg-cart-12-lead.glb",
      objectName: "ecg_cart",
    });
    loadErrorCallbacks[0]?.(new Error("missing file"));
    expect(failures).toEqual([]);
  });
});
