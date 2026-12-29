import {
  createExamCodeSignInGate,
  createExamCodeTokenStore,
} from "@xr-station-lib/station-api";

/** Structural types derived from the published signatures, not new exports. */
type GateOptions = Parameters<typeof createExamCodeSignInGate>[0];
type ScreenDocument = NonNullable<GateOptions["doc"]>;
type ScreenElement = NonNullable<ScreenDocument["body"]>;
type TokenStorage = NonNullable<Parameters<typeof createExamCodeTokenStore>[0]>;
import { describe, expect, it, vi } from "vitest";

// SIGN3: in hosted mode the learner page shows the exam-code screen first;
// the token it wins lives in memory/sessionStorage, never in an address.

class FakeElement {
  children: FakeElement[] = [];
  style = { cssText: "" };
  attributes = new Map<string, string>();
  listeners = new Map<string, Array<(event: { preventDefault(): void }) => void>>();
  textContent: string | null = "";
  value = "";
  disabled = false;
  focused = false;
  parent: FakeElement | undefined;

  constructor(readonly tagName: string) {}

  appendChild(child: ScreenElement): unknown {
    const element = child as unknown as FakeElement;
    element.parent = this;
    this.children.push(element);
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  addEventListener(type: string, listener: (event: { preventDefault(): void }) => void): void {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  remove(): void {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((child) => child !== this);
    }
  }

  focus(): void {
    this.focused = true;
  }

  submit(): void {
    for (const listener of this.listeners.get("submit") ?? []) {
      listener({ preventDefault: () => undefined });
    }
  }

  findByTag(tagName: string): FakeElement | undefined {
    if (this.tagName === tagName) return this;
    for (const child of this.children) {
      const found = child.findByTag(tagName);
      if (found) return found;
    }
    return undefined;
  }
}

function fakeDocument(): { doc: ScreenDocument; body: FakeElement } {
  const body = new FakeElement("body");
  const doc: ScreenDocument = {
    createElement: (tag: string) => new FakeElement(tag) as unknown as ScreenElement,
    body: body as unknown as ScreenElement,
  };
  return { doc, body };
}

function memoryStorage(initial: Record<string, string> = {}): TokenStorage & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

async function tick(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  await tick();
  return done;
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function textResponse(status: number, body: string): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      throw new Error("not json");
    },
    text: async () => body,
  } as unknown as Response;
}

describe("createExamCodeSignInGate", () => {
  it("shows no screen and resolves at once when the API answers token-less (local mode)", async () => {
    const { doc, body } = fakeDocument();
    const fetcher = vi.fn(async () => jsonResponse(200, { ok: true }));
    const gate = createExamCodeSignInGate({
      baseUrl: "http://localhost:3000/",
      fetch: fetcher as unknown as typeof fetch,
      doc,
      store: createExamCodeTokenStore(memoryStorage()),
    });

    await gate.ready;
    expect(body.children).toHaveLength(0);
    expect(gate.getAccessToken()).toBeUndefined();
    expect(fetcher).toHaveBeenCalledWith("http://localhost:3000/providers/health", { method: "GET" });
  });

  it("resolves without a screen when the API cannot be reached", async () => {
    const { doc, body } = fakeDocument();
    const gate = createExamCodeSignInGate({
      baseUrl: "http://localhost:3000",
      fetch: (async () => {
        throw new Error("down");
      }) as unknown as typeof fetch,
      doc,
      store: createExamCodeTokenStore(memoryStorage()),
    });

    await gate.ready;
    expect(body.children).toHaveLength(0);
  });

  it("shows the exam-code screen in hosted mode, refuses a wrong code in place, then signs in and removes the screen", async () => {
    const { doc, body } = fakeDocument();
    const storage = memoryStorage();
    const fetcher = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (url.endsWith("/providers/health")) {
        return jsonResponse(401, { error: "unauthorized", reason: "missing_token" });
      }
      const submitted = JSON.parse(init?.body ?? "{}") as { code?: string };
      if (submitted.code?.trim().toLowerCase() === "abcd-2345") {
        return jsonResponse(200, { accessToken: "learner-token-1", learnerId: "learner_random_1" });
      }
      return jsonResponse(401, { error: "invalid_exam_code", message: "That code did not work. Check it and try again." });
    });
    const gate = createExamCodeSignInGate({
      baseUrl: "http://localhost:3000",
      fetch: fetcher as unknown as typeof fetch,
      doc,
      store: createExamCodeTokenStore(storage),
    });
    await tick();

    expect(await settled(gate.ready)).toBe(false);
    expect(body.children).toHaveLength(1);
    const form = body.findByTag("form") as FakeElement;
    const heading = body.findByTag("h1") as FakeElement;
    const input = body.findByTag("input") as FakeElement;
    const errorLine = body.findByTag("p") as FakeElement;
    const button = body.findByTag("button") as FakeElement;
    expect(heading.textContent).toBe("Enter your exam code");
    expect(input.attributes.get("aria-label")).toBe("Exam code");
    expect(input.attributes.get("autocomplete")).toBe("off");
    expect(input.focused).toBe(true);
    expect(button.textContent).toBe("Sign in");

    input.value = "ZZZZ-ZZZZ";
    form.submit();
    await tick();
    await tick();
    expect(errorLine.textContent).toBe("That code did not work. Check it and try again.");
    expect(await settled(gate.ready)).toBe(false);
    expect(body.children).toHaveLength(1);

    input.value = " abcd-2345 ";
    form.submit();
    await gate.ready;
    expect(body.children).toHaveLength(0);
    expect(gate.getAccessToken()).toBe("learner-token-1");
    expect(storage.values.get("openclinxr.examCodeToken")).toBe("learner-token-1");
    const signInCall = fetcher.mock.calls.find(([url]) => String(url).endsWith("/exam-codes/sign-in"));
    expect((signInCall?.[1] as { headers?: unknown } | undefined)?.headers).toEqual({ "content-type": "application/json" });
  });

  it("shows the plain wait-a-minute line when sign-in is rate limited", async () => {
    const { doc, body } = fakeDocument();
    const fetcher = vi.fn(async (url: string) =>
      url.endsWith("/providers/health")
        ? jsonResponse(401, {})
        : textResponse(429, "Too many tries. Wait a minute."),
    );
    const gate = createExamCodeSignInGate({
      baseUrl: "http://localhost:3000",
      fetch: fetcher as unknown as typeof fetch,
      doc,
      store: createExamCodeTokenStore(memoryStorage()),
    });
    await tick();
    const form = body.findByTag("form") as FakeElement;
    (body.findByTag("input") as FakeElement).value = "2222-2222";
    form.submit();
    await tick();
    await tick();
    expect((body.findByTag("p") as FakeElement).textContent).toBe("Too many tries. Wait a minute.");
    expect(await settled(gate.ready)).toBe(false);
  });

  it.each([
    ["the server fails", () => jsonResponse(500, {})],
    ["the network fails", () => { throw new TypeError("network"); }],
  ])("does not blame the code when %s", async (_name, answer) => {
    const { doc, body } = fakeDocument();
    const fetcher = vi.fn(async (url: string) => (url.endsWith("/providers/health") ? jsonResponse(401, {}) : answer()));
    createExamCodeSignInGate({
      baseUrl: "http://localhost:3000",
      fetch: fetcher as unknown as typeof fetch,
      doc,
      store: createExamCodeTokenStore(memoryStorage()),
    });
    await tick();
    (body.findByTag("input") as FakeElement).value = "2222-2222";
    (body.findByTag("form") as FakeElement).submit();
    await tick();
    await tick();
    expect((body.findByTag("p") as FakeElement).textContent).toBe("The exam server is not answering. Try again in a moment.");
  });

  it("keeps a held token without a screen, and clears it and shows the screen when the API refuses it", async () => {
    const firstDoc = fakeDocument();
    const store = createExamCodeTokenStore(memoryStorage({ "openclinxr.examCodeToken": "held-token" }));
    const seenAuth: Array<string | undefined> = [];
    const okFetcher = vi.fn(async (_url: string, init?: { headers?: Record<string, string> }) => {
      seenAuth.push(init?.headers?.["authorization"]);
      return jsonResponse(200, { ok: true });
    });
    const held = createExamCodeSignInGate({
      baseUrl: "http://localhost:3000",
      fetch: okFetcher as unknown as typeof fetch,
      doc: firstDoc.doc,
      store,
    });
    await held.ready;
    expect(firstDoc.body.children).toHaveLength(0);
    expect(seenAuth).toEqual(["Bearer held-token"]);
    expect(held.getAccessToken()).toBe("held-token");

    const secondDoc = fakeDocument();
    const refused = createExamCodeSignInGate({
      baseUrl: "http://localhost:3000",
      fetch: (async () => jsonResponse(401, {})) as unknown as typeof fetch,
      doc: secondDoc.doc,
      store,
    });
    await tick();
    expect(store.get()).toBeUndefined();
    expect(secondDoc.body.children).toHaveLength(1);
    expect(await settled(refused.ready)).toBe(false);
  });
});

describe("createExamCodeTokenStore", () => {
  it("keeps the token in sessionStorage and memory, and falls back to memory when storage throws", () => {
    const storage = memoryStorage();
    const store = createExamCodeTokenStore(storage);
    expect(store.get()).toBeUndefined();
    store.set("tok-1");
    expect(store.get()).toBe("tok-1");
    expect(storage.values.get("openclinxr.examCodeToken")).toBe("tok-1");
    store.clear();
    expect(store.get()).toBeUndefined();
    expect(storage.values.has("openclinxr.examCodeToken")).toBe(false);

    const throwing: TokenStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    const memoryOnly = createExamCodeTokenStore(throwing);
    memoryOnly.set("tok-2");
    expect(memoryOnly.get()).toBe("tok-2");
    memoryOnly.clear();
    expect(memoryOnly.get()).toBeUndefined();
  });
});
