import { describe, expect, it } from "vitest";
import { hostDrawsStrandHair } from "./load-strand-hair.js";

const gpu = () => "ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Max)";
const serverGpu = () => "NVIDIA GeForce RTX 4090/PCIe/SSE2";

describe("hostDrawsStrandHair", () => {
  it("draws strands on any host with a hardware GPU, XR streaming servers included", () => {
    expect(hostDrawsStrandHair("", gpu)).toBe(true);
    expect(hostDrawsStrandHair("", serverGpu)).toBe(true);
  });
  it("keeps card hair on a software renderer or without WebGL2", () => {
    expect(hostDrawsStrandHair("", () => "Google SwiftShader")).toBe(false);
    expect(hostDrawsStrandHair("", () => "")).toBe(false);
  });
  it("obeys the URL on any host", () => {
    expect(hostDrawsStrandHair("?hair=strand", () => "")).toBe(true);
    expect(hostDrawsStrandHair("?hair=cards", gpu)).toBe(false);
  });
});
