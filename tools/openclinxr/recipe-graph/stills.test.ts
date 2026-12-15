import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { StillStore, isStillView } from "./stills.js";

const VIEWS = ["front", "side", "three_quarter_left", "three_quarter_right"] as const;

function fakeRenderer(seen: string[], delayMs = 0, failWith?: unknown) {
  return async (glb: string, outDir: string): Promise<void> => {
    seen.push(glb);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    if (failWith !== undefined) throw failWith;
    const { mkdirSync } = await import("node:fs");
    mkdirSync(outDir, { recursive: true });
    for (const v of VIEWS) {
      writeFileSync(join(outDir, `${v}.png`), `png:${v}:${glb}`);
    }
  };
}

describe("stills store", () => {
  it("recognises the four canonical views", () => {
    expect(isStillView("front")).toBe(true);
    expect(isStillView("nope")).toBe(false);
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
