import { resolveFibreMaterialFromPigment, strandHairDtSeconds } from "@xr-scene-lib/hair-light";
import { attachStrandHair } from "@xr-scene-lib/hair-loading";
import {
  Bone,
  BufferAttribute,
  BufferGeometry,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Skeleton,
  SkinnedMesh,
} from "three";
import { afterEach, describe, expect, it } from "vitest";

/**
 * Frame-dt quantisation (extracted from `driveFromScene`, behaviour identical):
 * without the deterministic-capture flag dt is the raw clamped wall dt;
 * with it dt is a whole multiple of 1/60 (capped at 6 units = 0.1 s).
 */
describe("strandHairDtSeconds", () => {
  it("passes the raw clamped wall dt without the flag", () => {
    expect(strandHairDtSeconds(16.666, false)).toBeCloseTo(0.016666, 6);
    expect(strandHairDtSeconds(33.3, false)).toBeCloseTo(0.0333, 6);
    // 33.3 ms is deliberately not a whole 1/60 unit: raw dt must not snap.
    expect(strandHairDtSeconds(33.3, false) * 60).not.toBeCloseTo(Math.round(strandHairDtSeconds(33.3, false) * 60), 6);
    expect(strandHairDtSeconds(250, false)).toBe(0.1);
    expect(strandHairDtSeconds(1000, false)).toBe(0.1);
  });

  it("quantises to whole 1/60 units under the flag", () => {
    expect(strandHairDtSeconds(16.7, true)).toBeCloseTo(1 / 60, 12);
    expect(strandHairDtSeconds(33.3, true)).toBeCloseTo(2 / 60, 12);
    expect(strandHairDtSeconds(50, true)).toBeCloseTo(3 / 60, 12);
    expect(strandHairDtSeconds(8, true)).toBe(0);
    expect(strandHairDtSeconds(250, true)).toBeCloseTo(6 / 60, 12);
    for (const elapsedMs of [0, 8.3, 16.7, 33.3, 50, 100, 250, 1000]) {
      const dt = strandHairDtSeconds(elapsedMs, true);
      expect(dt * 60).toBeCloseTo(Math.round(dt * 60), 9);
    }
  });
});

/** Minimal .cxrhair with the given per-LOD dynamics values and guide spacing. */
function tinyBytes(dynamics: number[], spacing = 0.012): ArrayBuffer {
  const G = 4;
  const P = 4;
  const childCount = 6;
  const size = 64 + G * P * 16 + childCount * 24 + dynamics.length * 24 + 96;
  const buffer = new ArrayBuffer(size);
  const view = new DataView(buffer);
  for (let i = 0; i < 4; i++) view.setUint8(i, [0x43, 0x58, 0x52, 0x48][i] as number);
  view.setUint32(4, 1, true);
  view.setUint32(8, G, true);
  view.setUint32(12, P, true);
  view.setUint32(16, childCount, true);
  view.setUint32(20, dynamics.length, true);
  view.setFloat32(24, 0.001, true);
  view.setFloat32(28, 0.3, true);
  view.setFloat32(32, 0.35, true);
  view.setFloat32(36, 0.0, true);
  let offset = 64;
  for (let g = 0; g < G; g++) {
    for (let i = 0; i < P; i++) {
      view.setFloat32(offset, 0.05 * g, true);
      view.setFloat32(offset + 4, 0.05 - spacing * i, true);
      view.setFloat32(offset + 8, 0.01 * g, true);
      view.setFloat32(offset + 12, i / (P - 1), true);
      offset += 16;
    }
  }
  for (let c = 0; c < childCount; c++) {
    const b = offset + c * 24;
    view.setUint16(b, c % G, true);
    view.setUint16(b + 2, (c + 1) % G, true);
    view.setUint16(b + 4, (c + 2) % G, true);
    view.setUint16(b + 6, 0, true);
    view.setFloat32(b + 8, 0.5, true);
    view.setFloat32(b + 12, 0.3, true);
    view.setFloat32(b + 16, c + 1, true);
    view.setFloat32(b + 20, 1, true);
  }
  offset += childCount * 24;
  const strands = [childCount, 2];
  dynamics.forEach((dyn, li) => {
    const b = offset + li * 24;
    view.setUint32(b, 0, true);
    view.setUint32(b + 4, strands[li] as number, true);
    view.setUint32(b + 8, 3, true);
    view.setFloat32(b + 12, 1, true);
    view.setFloat32(b + 16, li === dynamics.length - 1 ? Infinity : 1, true);
    view.setFloat32(b + 20, dyn, true);
  });
  offset += dynamics.length * 24;
  for (let i = 0; i < 4; i++) view.setUint8(offset + i, [0x53, 0x4b, 0x55, 0x4c][i] as number);
  view.setFloat32(offset + 16, 0.09, true);
  view.setFloat32(offset + 20, 0.11, true);
  view.setFloat32(offset + 24, 0.09, true);
  view.setFloat32(offset + 92, 0.5, true);
  return buffer;
}

/** Actor with spine/neck/head bones, one mixed-weight skin triangle and (optionally) card hair. */
function buildAttachActor(withCards = true) {
  const spine = new Bone();
  spine.name = "spine";
  const neck = new Bone();
  neck.name = "neck";
  neck.position.set(0, 0.1, 0);
  const head = new Bone();
  head.name = "head";
  head.position.set(0, 0.15, 0);
  spine.add(neck);
  neck.add(head);
  const actor = new Group();
  actor.add(spine);
  actor.updateMatrixWorld(true);
  const skeleton = new Skeleton([spine, neck, head]);

  // Horizontal triangle in the groom plane y=0.05 covering the guide roots;
  // world = groom + (0, 0.25, 0).
  const skinGeometry = new BufferGeometry();
  skinGeometry.setAttribute("position", new BufferAttribute(new Float32Array([
    -0.1, 0.3, -0.02, 0.2, 0.3, -0.02, 0.05, 0.3, 0.06,
  ]), 3));
  skinGeometry.setAttribute("skinIndex", new BufferAttribute(new Uint16Array([
    2, 1, 0, 0, 2, 1, 0, 0, 2, 1, 0, 0,
  ]), 4));
  skinGeometry.setAttribute("skinWeight", new BufferAttribute(new Float32Array([
    0.5, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0.5, 0.5, 0, 0,
  ]), 4));
  skinGeometry.setIndex([0, 1, 2]);
  const skin = new SkinnedMesh(skinGeometry, new MeshBasicMaterial({ name: "mpfb_skin_test" }));
  skin.bind(skeleton, new Matrix4());
  actor.add(skin);

  const cardGeometry = new BufferGeometry();
  cardGeometry.setAttribute("position", new BufferAttribute(new Float32Array([
    0, 0.3, 0, 0.05, 0.3, 0, 0, 0.35, 0,
  ]), 3));
  cardGeometry.setAttribute("skinIndex", new BufferAttribute(new Uint16Array([
    2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0,
  ]), 4));
  cardGeometry.setAttribute("skinWeight", new BufferAttribute(new Float32Array([
    1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
  ]), 4));
  cardGeometry.setIndex([0, 1, 2]);
  const cards = new SkinnedMesh(cardGeometry, new MeshBasicMaterial({ name: "fitted_hair_test" }));
  cards.bind(skeleton, new Matrix4());
  if (withCards) actor.add(cards);
  return { actor, skin, cards };
}

const attachment = {
  file: "hair.cxrhair",
  color: "#3b2a1e",
  headBone: "head",
  // Identity groom -> head bone: groom origin is the head bone origin, so
  // groom coordinates are world bind positions minus (0, 0.25, 0).
  headLocalToBone: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
};

describe("attachStrandHair legacy colour (S1b)", () => {
  afterEach(() => {
    delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  });

  // The legacy material colour is the strand-hair.json attachment colour:
  // two station outputs differing only in entry colour must give two
  // different uAlbedo values at the material (the S1 capture proof kept the
  // shipped index entry, so requested colours never reached the renderer).
  it("station entry colour reaches the material albedo (two colours, two albedos)", () => {
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 0;
    const albedoOf = (color: string): string => {
      const { actor } = buildAttachActor();
      const hair = attachStrandHair(actor, tinyBytes([4, 1], 0.05), { ...attachment, color });
      let hex = "";
      hair.object.traverse((o) => {
        if (hex) return;
        const uniforms = (o as { material?: { uniforms?: Record<string, { value?: { getHexString?: () => string } }> } }).material?.uniforms;
        hex = uniforms?.["uAlbedo"]?.value?.getHexString?.() ?? "";
      });
      hair.dispose();
      return hex;
    };
    expect(albedoOf("#e2d7c1")).toBe("e2d7c1");
    expect(albedoOf("#1b1716")).toBe("1b1716");
    expect(albedoOf("#a04a22")).toBe("a04a22");
  });
});

describe("attachStrandHair eyebrow colour", () => {
  afterEach(() => {
    delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  });

  function actorWithFace() {
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 0;
    const { actor } = buildAttachActor(false);
    const brow = new MeshBasicMaterial({ name: "openclinxr_fitted_eyebrow_03_mat", color: "#101010" });
    const lash = new MeshBasicMaterial({ name: "openclinxr_fitted_eyelash_01_mat", color: "#101010" });
    actor.add(new Mesh(new BufferGeometry(), brow), new Mesh(new BufferGeometry(), lash));
    return { actor, brow, lash };
  }

  it("gives the eyebrows the entry's colour and leaves the lashes alone", () => {
    const { actor, brow, lash } = actorWithFace();
    attachStrandHair(actor, tinyBytes([4, 1], 0.05), { ...attachment, browColor: "#987d50" }).dispose();
    expect([brow.color.getHexString(), lash.color.getHexString()]).toEqual(["987d50", "101010"]);
  });

  it("leaves the eyebrows alone when the entry has no eyebrow colour, and refuses a bad one", () => {
    const { actor, brow } = actorWithFace();
    attachStrandHair(actor, tinyBytes([4, 1], 0.05), attachment).dispose();
    expect(brow.color.getHexString()).toBe("101010");
    expect(() => attachStrandHair(actor, tinyBytes([4, 1], 0.05), { ...attachment, browColor: "brown" })).toThrow(/browColor/);
  });
});

describe("attachStrandHair without card hair (G2-2)", () => {
  afterEach(() => {
    delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  });

  it("attaches strands to a body with no card hair, parented on the head bone", () => {
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 0;
    const { actor, skin } = buildAttachActor(false);
    const hair = attachStrandHair(actor, tinyBytes([1, 1]), attachment);
    const headBone = skin.skeleton.bones.find((b) => b.name === "head");
    expect(hair.object.parent).toBe(headBone);
    expect(skin.visible).toBe(true);
    hair.dispose();
  });

  it("still refuses a missing head bone, with its own message", () => {
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 0;
    const { actor } = buildAttachActor(false);
    expect(() => attachStrandHair(actor, tinyBytes([1, 1]), { ...attachment, headBone: "no-such-bone" }))
      .toThrow(/no head bone "no-such-bone"/);
  });

  it("still refuses a malformed headLocalToBone matrix, with its own message", () => {
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 0;
    const { actor } = buildAttachActor(false);
    expect(() => attachStrandHair(actor, tinyBytes([1, 1]), { ...attachment, headLocalToBone: attachment.headLocalToBone.slice(0, 15) }))
      .toThrow(/headLocalToBone needs 16 numbers/);
  });
});

describe("attachStrandHair skin binding (A12)", () => {
  afterEach(() => {
    delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  });

  it("creates a binding for a scalp-bound groom on a skinned actor and hides cards", () => {
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 0;
    const { actor, cards } = buildAttachActor();
    const hair = attachStrandHair(actor, tinyBytes([1, 1]), attachment);
    const stats = (hair.object.userData as { skinBindingStats?: { boundGuideCount: number } }).skinBindingStats;
    expect(stats?.boundGuideCount).toBeGreaterThanOrEqual(1);
    expect(cards.visible).toBe(false);
    hair.dispose();
  });

  it("creates no binding for a dynamic long groom", () => {
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 0;
    const { actor } = buildAttachActor();
    const hair = attachStrandHair(actor, tinyBytes([4, 1], 0.05), attachment);
    expect((hair.object.userData as { skinBindingStats?: unknown }).skinBindingStats).toBeUndefined();
    hair.dispose();
  });
});


describe("attachStrandHair advanced shading (A26 S2/S3)", () => {
  afterEach(() => {
    delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  });

  const pigment = {
    model: "principled-melanin-v1" as const,
    melanin: 0.65,
    melanin_redness: 0.35,
    selection_seed: "a26-test-attach-2026-12-18",
    selection_note: "test choice (demonstration only)",
  };

  it("case pigment resolves on the real attach path with the shared material hash", () => {
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 0;
    const { actor, cards } = buildAttachActor();
    const hair = attachStrandHair(actor, tinyBytes([1, 1]), attachment, {
      shading: "advanced",
      actorId: "patient_robert_hayes_v1",
      glbKey: "mpfb-gown-ed-robert-hayes.glb",
      pigment,
    });
    const expected = resolveFibreMaterialFromPigment({
      actorId: "patient_robert_hayes_v1", glbKey: "mpfb-gown-ed-robert-hayes.glb", pigment,
    });
    const d = hair.diagnostics();
    expect(d.activeShading).toBe("advanced");
    expect(d.materialHash).toBe(expected.materialHash);
    expect(d.pigment?.melanin).toBe(0.65);
    expect(cards.visible).toBe(false);
    hair.dispose();
  });

  it("invalid case pigment is rejected before anything changes", () => {
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 0;
    const { actor, cards } = buildAttachActor();
    expect(() => attachStrandHair(actor, tinyBytes([1, 1]), attachment, {
      shading: "advanced",
      actorId: "patient_robert_hayes_v1",
      glbKey: "mpfb-gown-ed-robert-hayes.glb",
      pigment: { model: "principled-melanin-v1", melanin: 2, melanin_redness: 0.5 },
    })).toThrow(/refusing/);
    expect(cards.visible).toBe(true);
  });

  it("advanced legacy-colour resolution requires the attachment sha256 provenance", () => {
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 0;
    const { actor } = buildAttachActor();
    expect(() => attachStrandHair(actor, tinyBytes([1, 1]), attachment, {
      shading: "advanced",
      glbKey: "mpfb-clinical-nurse-adult.glb",
    })).toThrow(/sha256/);
  });
});
