import { describe, expect, it } from "vitest";
import { hostDrawsStrandHair } from "./load-strand-hair.js";

const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/149.0.0.0 Safari/537.36";
const quest = "Mozilla/5.0 (X11; Linux x86_64; Quest 3) OculusBrowser/41.0 Chrome/138.0.0.0 VR Safari/537.36";
const gpu = () => "ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Max)";

describe("hostDrawsStrandHair", () => {
  it("draws strands on a computer with a GPU", () => expect(hostDrawsStrandHair("", mac, gpu)).toBe(true));
  it("keeps card hair on a standalone headset", () => expect(hostDrawsStrandHair("", quest, gpu)).toBe(false));
  it("keeps card hair on a software renderer or without WebGL2", () => {
    expect(hostDrawsStrandHair("", mac, () => "Google SwiftShader")).toBe(false);
    expect(hostDrawsStrandHair("", mac, () => "")).toBe(false);
  });
  it("obeys the URL on any host", () => {
    expect(hostDrawsStrandHair("?hair=strand", quest, gpu)).toBe(true);
    expect(hostDrawsStrandHair("?hair=cards", mac, gpu)).toBe(false);
  });
});
