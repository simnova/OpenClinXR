import { describe, expect, it, vi } from "vitest";
import { gazedActorId, gazeViewOf } from "@xr-sync-client-lib/addressed-actor";
import { mountDirectLearnerUtteranceBox } from "@openclinxr/xr-sync-client/headset";

type PlacedObject = NonNullable<Parameters<typeof gazeViewOf>[0]>;

const CAST = [
  { actorId: "patient_robert_v1", role: "patient", displayName: "Robert Hayes" },
  { actorId: "nurse_maria_v1", role: "nurse", displayName: "Maria Alvarez" },
  { actorId: "relative_lay2_0", role: "family", displayName: "Lay2 Relative" },
];

// resolveDirectAddressee stays internal to direct-utterance.ts (only the mounted box calls it);
// its behaviour is reached through the published box: type a sentence, click Say, see who submit gets.
describe("direct utterance addressee (PHY10)", () => {
  const ask = (text: string, cast = CAST, gazedId?: string) => {
    const submit = vi.fn(async () => undefined);
    const parent = new FakeElement("div");
    mountDirectLearnerUtteranceBox({
      box: { doc: { createElement: (tag: string) => new FakeElement(tag) }, parent } as never,
      cast: () => cast,
      submit,
      ...(gazedId === undefined ? {} : { gazeView: () => ({ eye: { x: 0, y: 1, z: 0 }, forward: { x: 0, y: 0, z: -1 }, actors: [{ actorId: gazedId, x: 0, y: 1, z: -2 }] }) }),
    });
    const input = parent.find("direct-utterance-input") as FakeElement;
    input.value = text;
    parent.find("direct-utterance-send")?.fire("click");
    return submit;
  };

  it("full name vocative wins", async () => {
    const submit = ask("Lay2 Relative, can you raise your right arm?");
    await tick();
    expect(submit).toHaveBeenCalledWith("relative_lay2_0", "Lay2 Relative, can you raise your right arm?");
  });
  it("first-name vocative wins", async () => {
    const submit = ask("Maria, what are the vitals?");
    await tick();
    expect(submit).toHaveBeenCalledWith("nurse_maria_v1", "Maria, what are the vitals?");
  });
  it("role vocative wins", async () => {
    const submit = ask("Nurse, please repeat that");
    await tick();
    expect(submit).toHaveBeenCalledWith("nurse_maria_v1", "Nurse, please repeat that");
  });
  it("trailing name addresses too", async () => {
    const submit = ask("can you raise your right arm, Robert?");
    await tick();
    expect(submit).toHaveBeenCalledWith("patient_robert_v1", "can you raise your right arm, Robert?");
  });
  it("no vocative falls back to the patient, then to gaze when given", async () => {
    const noGaze = ask("can you raise your right arm?");
    await tick();
    expect(noGaze).toHaveBeenCalledWith("patient_robert_v1", "can you raise your right arm?");
    const gazed = ask("can you raise your right arm?", CAST, "nurse_maria_v1");
    await tick();
    expect(gazed).toHaveBeenCalledWith("nurse_maria_v1", "can you raise your right arm?");
  });
  it("empty cast addresses nobody", async () => {
    const submit = ask("hello", []);
    await tick();
    expect(submit).not.toHaveBeenCalled();
  });
  it("PHY12 fix 7: an unmatched name falls back to the patient", async () => {
    const submit = ask("Nobody Special, can you raise your right arm?");
    await tick();
    expect(submit).toHaveBeenCalledWith("patient_robert_v1", "Nobody Special, can you raise your right arm?");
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

function mounted(submit: (actorId: string, text: string) => Promise<void>, enabled = true) {
  const parent = new FakeElement("div");
  const handle = mountDirectLearnerUtteranceBox({
    box: { doc: { createElement: (tag: string) => new FakeElement(tag) }, parent } as never,
    cast: () => CAST,
    submit,
    enabled: () => enabled,
  });
  return { parent, handle: handle as unknown as Record<keyof typeof handle, FakeElement> };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("mountDirectLearnerUtteranceBox (PHY10)", () => {
  it("mounts input, Say button, caption and status in the parent", () => {
    const { parent } = mounted(async () => undefined);
    expect(parent.find("direct-utterance-input")).toBeDefined();
    expect(parent.find("direct-utterance-send")?.textContent).toBe("Say");
    expect(parent.find("direct-learner-caption")).toBeDefined();
    expect(parent.find("direct-movement-status")).toBeDefined();
  });

  it("clicking Say sends the trimmed text to the addressed actor and clears the input", async () => {
    const submit = vi.fn(async () => undefined);
    const { parent, handle } = mounted(submit);
    handle.input.value = "  Lay2 Relative, can you raise your right arm?  ";
    handle.button.fire("click");
    await tick();
    expect(submit).toHaveBeenCalledWith("relative_lay2_0", "Lay2 Relative, can you raise your right arm?");
    expect(handle.input.value).toBe("");
    expect(handle.caption.textContent).toBe("You said: Lay2 Relative, can you raise your right arm?");
    expect(parent.find("direct-utterance-input")).toBe(handle.input);
  });

  it("PHY12 fix 3: while waiting only 'Waiting for reply' shows, and a finished reply leaves no technical text", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { handle } = mounted(async () => gate);
    handle.input.value = "can you raise your right arm?";
    handle.button.fire("click");
    await tick();
    expect(handle.status.textContent).toBe("Waiting for reply");
    release?.();
    await tick();
    expect(handle.status.textContent).toBe("");
  });

  it("Enter submits, blank and overlong text send nothing", async () => {
    const submit = vi.fn(async () => undefined);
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
    const submit = vi.fn(async () => undefined);
    const { handle } = mounted(submit, false);
    handle.input.value = "can you wave?";
    handle.button.fire("click");
    await tick();
    expect(submit).not.toHaveBeenCalled();
    expect(handle.status.textContent).toContain("other conversation box");
  });

  it("PHY12 fix 3: a failed submit paints one plain sentence, never the technical error", async () => {
    const { handle } = mounted(async () => {
      throw new Error("case server down at 127.0.0.1:3421");
    });
    handle.input.value = "can you wave?";
    handle.button.fire("click");
    await tick();
    expect(handle.status.textContent).toBe("The reply failed. Please try again.");
  });
});

describe("the person in view answers a sentence that names nobody", () => {
  const people = [
    { actorId: "patient_robert_v1", x: 0, y: 1, z: -2 },
    { actorId: "relative_lay2_0", x: 2, y: 1.2, z: 0 },
  ];
  const ask = (text: string, forward: { x: number; y: number; z: number }) => {
    const submit = vi.fn(async () => undefined);
    const parent = new FakeElement("div");
    mountDirectLearnerUtteranceBox({
      box: { doc: { createElement: (tag: string) => new FakeElement(tag) }, parent } as never,
      cast: () => CAST,
      submit,
      gazeView: () => ({ eye: { x: 0, y: 1.6, z: 0 }, forward, actors: people }),
    });
    const input = parent.find("direct-utterance-input") as FakeElement;
    input.value = text;
    parent.find("direct-utterance-send")?.fire("click");
    return (submit.mock.calls as unknown as string[][])[0]?.[0];
  };
  it("looking at the relative asks the relative; at the patient, the patient; at nobody, the patient", () => {
    expect(ask("how are you feeling?", { x: 1, y: 0, z: 0 })).toBe("relative_lay2_0");
    expect(ask("how are you feeling?", { x: 0, y: 0, z: -1 })).toBe("patient_robert_v1");
    expect(ask("how are you feeling?", { x: 0, y: 0, z: 1 })).toBe("patient_robert_v1");
  });
  it("a name still wins over the view", () => {
    expect(ask("Robert, how are you feeling?", { x: 1, y: 0, z: 0 })).toBe("patient_robert_v1");
  });
});

describe("gazeViewOf", () => {
  const placed = (x: number, y: number, z: number, head?: PlacedObject): PlacedObject => ({
    matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1] },
    updateWorldMatrix: () => undefined,
    getObjectByName: (name) => (name === "head" ? head : undefined),
  });
  it("uses the real head of a person who lies away from their slot, and the camera's own direction", () => {
    const view = gazeViewOf(placed(0, 1.6, 0), [
      ["patient", placed(3, 0, -2, placed(0, 0.8, -2))],
      ["relative", placed(-2, 0, 1)],
    ]);
    expect(view?.forward).toEqual({ x: -0, y: -0, z: -1 });
    expect(view?.actors).toEqual([
      { actorId: "patient", x: 0, y: 0.8, z: -2 },
      { actorId: "relative", x: -2, y: 1.18, z: 1 },
    ]);
    expect(view && gazedActorId(view.eye, view.forward, view.actors)).toBe("patient");
    expect(gazeViewOf(undefined, [])).toBeUndefined();
  });
});
