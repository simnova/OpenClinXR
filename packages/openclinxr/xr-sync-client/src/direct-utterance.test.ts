import { describe, expect, it, vi } from "vitest";
import {
  type DirectUtteranceCastActor,
  mountDirectLearnerUtteranceBox,
  resolveDirectAddressee,
} from "./direct-utterance.js";

const CAST: DirectUtteranceCastActor[] = [
  { actorId: "patient_robert_v1", role: "patient", displayName: "Robert Hayes" },
  { actorId: "nurse_maria_v1", role: "nurse", displayName: "Maria Alvarez" },
  { actorId: "relative_lay2_0", role: "family", displayName: "Lay2 Relative" },
];

describe("resolveDirectAddressee (PHY10)", () => {
  it("full name vocative wins", () => {
    expect(resolveDirectAddressee("Lay2 Relative, can you raise your right arm?", CAST)).toBe("relative_lay2_0");
  });
  it("first-name vocative wins", () => {
    expect(resolveDirectAddressee("Maria, what are the vitals?", CAST)).toBe("nurse_maria_v1");
  });
  it("role vocative wins", () => {
    expect(resolveDirectAddressee("Nurse, please repeat that", CAST)).toBe("nurse_maria_v1");
  });
  it("trailing name addresses too", () => {
    expect(resolveDirectAddressee("can you raise your right arm, Robert?", CAST)).toBe("patient_robert_v1");
  });
  it("no vocative falls back to the patient, then to gaze when given", () => {
    expect(resolveDirectAddressee("can you raise your right arm?", CAST)).toBe("patient_robert_v1");
    expect(resolveDirectAddressee("can you raise your right arm?", CAST, "nurse_maria_v1")).toBe("nurse_maria_v1");
  });
  it("empty cast addresses nobody", () => {
    expect(resolveDirectAddressee("hello", [])).toBeUndefined();
  });
});

type Handler = (event: { key?: string; shiftKey?: boolean; isComposing?: boolean; preventDefault?: () => void; stopPropagation?: () => void }) => void;
class FakeElement {
  id = "";
  value = "";
  textContent: string | null = "";
  type = "";
  placeholder = "";
  children: FakeElement[] = [];
  handlers = new Map<string, Handler[]>();
  constructor(readonly tag: string) {}
  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }
  append(...children: FakeElement[]): void {
    this.children.push(...children);
  }
  addEventListener(type: string, fn: Handler): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  fire(type: string, event: { key?: string } = {}): void {
    for (const fn of this.handlers.get(type) ?? []) fn({ preventDefault: () => undefined, stopPropagation: () => undefined, ...event });
  }
  find(id: string): FakeElement | undefined {
    return this.id === id ? this : this.children.map((child) => child.find(id)).find((found) => found !== undefined);
  }
}

function mounted(submit: (actorId: string, text: string) => Promise<string>, enabled = true) {
  const parent = new FakeElement("div");
  const handle = mountDirectLearnerUtteranceBox({
    box: { doc: { createElement: (tag: string) => new FakeElement(tag) }, parent } as never,
    cast: () => CAST,
    submit,
    enabled: () => enabled,
  });
  return { parent, handle };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("mountDirectLearnerUtteranceBox (PHY10)", () => {
  it("mounts input, Say button, caption and status in the parent", () => {
    const { parent } = mounted(async () => "ok");
    expect(parent.find("direct-utterance-input")).toBeDefined();
    expect(parent.find("direct-utterance-send")?.textContent).toBe("Say");
    expect(parent.find("direct-learner-caption")).toBeDefined();
    expect(parent.find("direct-movement-status")).toBeDefined();
  });

  it("clicking Say sends the trimmed text to the addressed actor, clears the input and paints the returned status", async () => {
    const submit = vi.fn(async () => "Movement raise-right-arm: live, 90 frames, 2 bones, checks passed");
    const { parent, handle } = mounted(submit);
    handle.input.value = "  Lay2 Relative, can you raise your right arm?  ";
    handle.button.fire("click");
    await tick();
    expect(submit).toHaveBeenCalledWith("relative_lay2_0", "Lay2 Relative, can you raise your right arm?");
    expect(handle.input.value).toBe("");
    expect(handle.caption.textContent).toBe("You said: Lay2 Relative, can you raise your right arm?");
    expect(handle.status.textContent).toContain("checks passed");
    expect(parent.find("direct-utterance-input")).toBe(handle.input);
  });

  it("Enter submits, blank and overlong text send nothing", async () => {
    const submit = vi.fn(async () => "ok");
    const { handle } = mounted(submit);
    handle.input.value = "   ";
    handle.button.fire("click");
    handle.input.value = "x".repeat(501);
    handle.input.fire("keydown", { key: "Enter" });
    await tick();
    expect(submit).not.toHaveBeenCalled();
    handle.input.value = "can you wave?";
    handle.input.fire("keydown", { key: "Enter" });
    await tick();
    expect(submit).toHaveBeenCalledWith("patient_robert_v1", "can you wave?");
  });

  it("while the synced room owns the conversation the direct box refuses with a pointer to the synced box", async () => {
    const submit = vi.fn(async () => "ok");
    const { handle } = mounted(submit, false);
    handle.input.value = "can you wave?";
    handle.button.fire("click");
    await tick();
    expect(submit).not.toHaveBeenCalled();
    expect(handle.status.textContent).toContain("synced conversation box");
  });

  it("a failed submit paints the failure instead of throwing", async () => {
    const { handle } = mounted(async () => {
      throw new Error("case server down");
    });
    handle.input.value = "can you wave?";
    handle.button.fire("click");
    await tick();
    expect(handle.status.textContent).toContain("Reply failed: case server down");
  });
});
