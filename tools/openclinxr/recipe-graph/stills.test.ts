import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { HEAD_THREE_QUARTER_AZIMUTH_DEG, StillStore, findGroomForGlb, isStillView } from "./stills.js";

const VIEWS = ["front", "side", "three_quarter_left", "three_quarter_right", "interior"] as const;

function fakeRenderer(seen: string[], delayMs = 0, failWith?: unknown) {
  return async (glb: string, outDir: string): Promise<void> => {
    seen.push(glb);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    if (failWith !== undefined) throw failWith;
    mkdirSync(outDir, { recursive: true });
    for (const v of VIEWS) {
      writeFileSync(join(outDir, `${v}.png`), `png:${v}:${glb}`);
    }
  };
}

function fakeFaceRenderer(seen: string[], delayMs = 0, azimuths: number[] = []) {
  return async (glb: string, outPath: string, azimuthDeg = 0): Promise<void> => {
    seen.push(glb);
    azimuths.push(azimuthDeg);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    writeFileSync(outPath, `png:face:${glb}:${azimuthDeg}`);
  };
}

describe("stills store", () => {
  it("recognises the canonical views and face", () => {
    expect(isStillView("front")).toBe(true);
    expect(isStillView("face")).toBe(true);
    expect(isStillView("interior")).toBe(true);
    expect(isStillView("head_three_quarter")).toBe(true);
    expect(isStillView("nope")).toBe(false);
  });

  it("G2-3: head_three_quarter uses the strand browser capture when a groom sits beside the GLB", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-stills-head-"));
    // Supplied-route layout: {stem}/eye_texture/a.glb + {stem}/strand_hair/*
    const glb = join(tmp, "stem", "eye_texture", "a.glb");
    mkdirSync(dirname(glb), { recursive: true });
    writeFileSync(glb, "bytes-a");
    const hairDir = join(tmp, "stem", "strand_hair");
    mkdirSync(hairDir, { recursive: true });
    writeFileSync(join(hairDir, "hair.cxrhair"), "groom");
    writeFileSync(
      join(hairDir, "strand-hair.json"),
      JSON.stringify({ "a.glb": { file: "hair.cxrhair", color: "#3b2a1e", headBone: "head" } }),
    );
    expect(findGroomForGlb(glb)?.groomPath).toBe(join(hairDir, "hair.cxrhair"));
    const headSeen: string[] = [];
    const faceSeen: string[] = [];
    const store = new StillStore({
      storeDir: join(tmp, "stills"),
      renderFaceStill: fakeFaceRenderer(faceSeen),
      renderHeadStill: async (g, outPath) => {
        headSeen.push(g);
        writeFileSync(outPath, "png:head-strands");
      },
    });
    const first = await store.getStill(glb, "head_three_quarter");
    expect(first.bytes.toString()).toBe("png:head-strands");
    expect(headSeen).toEqual([glb]);
    expect(faceSeen).toEqual([]);
  });

  it("G2-3: head_three_quarter without a groom uses the Blender head still at three-quarter azimuth", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-stills-head-nogroom-"));
    const glb = join(tmp, "a.glb");
    writeFileSync(glb, "bytes-a");
    const azimuths: number[] = [];
    const store = new StillStore({
      storeDir: join(tmp, "stills"),
      renderFaceStill: fakeFaceRenderer([], 0, azimuths),
      renderHeadStill: async () => {
        throw new Error("browser capture must not run without a groom");
      },
    });
    const first = await store.getStill(glb, "head_three_quarter");
    expect(first.bytes.toString()).toContain("png:face:");
    expect(azimuths).toEqual([HEAD_THREE_QUARTER_AZIMUTH_DEG]);
  });

  it("routes face only to the face renderer and serves its cache hit", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-stills-face-"));
    const glb = join(tmp, "a.glb");
    writeFileSync(glb, "bytes-a");
    const canonical: string[] = [];
    const face: string[] = [];
    const store = new StillStore({
      storeDir: join(tmp, "stills"),
      renderStill: fakeRenderer(canonical, 80),
      renderFaceStill: fakeFaceRenderer(face),
    });
    const first = await store.getStill(glb, "face");
    expect(first.bytes.toString()).toContain("png:face:");
    expect(face).toEqual([glb]);
    expect(canonical).toEqual([]);
    await store.getStill(glb, "face");
    expect(face).toEqual([glb]);
  });

  it("keeps every canonical view on the existing four-view renderer", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-stills-canonical-"));
    const glb = join(tmp, "a.glb");
    writeFileSync(glb, "bytes-a");
    const canonical: string[] = [];
    const face: string[] = [];
    const store = new StillStore({
      storeDir: join(tmp, "stills"),
      renderStill: fakeRenderer(canonical, 80),
      renderFaceStill: fakeFaceRenderer(face),
    });
    await Promise.all(VIEWS.map((view) => store.getStill(glb, view)));
    expect(canonical).toEqual([glb]);
    expect(face).toEqual([]);
  });

  it("shares one face renderer across concurrent face requests", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-stills-face-c-"));
    const glb = join(tmp, "a.glb");
    writeFileSync(glb, "bytes-a");
    const seen: string[] = [];
    const store = new StillStore({ storeDir: join(tmp, "stills"), renderFaceStill: fakeFaceRenderer(seen, 80) });
    await Promise.all([store.getStill(glb, "face"), store.getStill(glb, "face")]);
    expect(seen).toEqual([glb]);
  });

  it("renders once then serves from disk", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-stills-"));
    const glb = join(tmp, "a.glb");
    writeFileSync(glb, "bytes-a");
    const seen: string[] = [];
    const store = new StillStore({ storeDir: join(tmp, "stills"), renderStill: fakeRenderer(seen) });
    const first = await store.getStill(glb, "front");
    expect(first.bytes.toString()).toContain("png:front:");
    expect(seen.length).toBe(1);
    const second = await store.getStill(glb, "side");
    expect(seen.length).toBe(1);
    expect(second.bytes.toString()).toContain("png:side:");
  });

  it("shares one render across concurrent requests", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-stills-c-"));
    const glb = join(tmp, "a.glb");
    writeFileSync(glb, "bytes-a");
    const seen: string[] = [];
    const store = new StillStore({ storeDir: join(tmp, "stills"), renderStill: fakeRenderer(seen, 80) });
    const [a, b] = await Promise.all([store.getStill(glb, "front"), store.getStill(glb, "front")]);
    expect(a.bytes.toString()).toContain("png:front:");
    expect(b.bytes.toString()).toContain("png:front:");
    expect(seen.length).toBe(1);
  });

  it("re-renders when the bytes change", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-stills-m-"));
    const glb = join(tmp, "a.glb");
    writeFileSync(glb, "bytes-a");
    const seen: string[] = [];
    const store = new StillStore({ storeDir: join(tmp, "stills"), renderStill: fakeRenderer(seen) });
    await store.getStill(glb, "front");
    expect(seen.length).toBe(1);
    writeFileSync(glb, "bytes-b-different");
    await store.getStill(glb, "front");
    expect(seen.length).toBe(2);
  });

  it("surfaces renderer failure", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-stills-f-"));
    const glb = join(tmp, "a.glb");
    writeFileSync(glb, "bytes-a");
    const boom = Object.assign(new Error("blender boom\nline2"), { status: 502 });
    const store = new StillStore({ storeDir: join(tmp, "stills"), renderStill: fakeRenderer([], 0, boom) });
    await expect(store.getStill(glb, "front")).rejects.toThrow("blender boom");
  });
});
