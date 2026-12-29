import "@testing-library/jest-dom/vitest";
import { createEntraSignIn } from "@openclinxr/ui-route-admin/entra-sign-in";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminApp } from "./app.js";

// SIGN4 wiring: with no Entra settings the app is unchanged; with a sign-in
// session injected the sidebar shows the control and the exam-codes panel
// and the GraphQL link send the session token. The Microsoft call itself is
// covered in ui-route-admin; nothing here reaches a network.

function fakeStorage(initial: Record<string, string> = {}) {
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

function futureSeconds(): number {
  return Math.floor(Date.now() / 1000) + 600;
}

function signedOutSignIn(navigate: (url: string) => void = () => undefined) {
  let fill = 21;
  return createEntraSignIn(
    { tenantId: "tenant-1", spaClientId: "spa-client-1", apiClientId: "api-client-1", authorityBaseUrl: "https://entra.example.test" },
    {
      storage: fakeStorage(),
      navigate,
      href: "http://localhost:3000/",
      origin: "http://localhost:3000",
      randomBytes: (length: number) => {
        fill += 1;
        return new Uint8Array(length).fill(fill);
      },
      digestSha256Base64Url: async (text: string) => createHash("sha256").update(text, "utf8").digest("base64url"),
    },
  );
}

function signedInSignIn(accessToken = "test-access-token") {
  return createEntraSignIn(
    { tenantId: "tenant-1", spaClientId: "spa-client-1", apiClientId: "api-client-1", authorityBaseUrl: "https://entra.example.test" },
    {
      storage: fakeStorage({
        "openclinxr.entra.session": JSON.stringify({ accessToken, displayName: "Ada Faculty", expiresAt: futureSeconds() }),
      }),
      href: "http://localhost:3000/",
      origin: "http://localhost:3000",
    },
  );
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  vi.stubGlobal("ResizeObserver", class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AdminApp Entra wiring", () => {
  it("shows no sign-in control when Entra is not configured", () => {
    render(<AdminApp />);
    expect(screen.getByRole("heading", { name: "OpenClinXR Admin" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in with Microsoft" })).toBeNull();
  });

  it("shows one Sign in with Microsoft button when signed out and starts the redirect", async () => {
    const navigated: string[] = [];
    render(<AdminApp entraSignIn={signedOutSignIn((target) => navigated.push(target))} />);

    // The pages wait, so none of them loads without a token.
    expect(screen.getByText("Sign in to work with cases, exams and reviews.")).toBeTruthy();
    expect(document.querySelector(".admin-heading")).toBeNull();
    const button = screen.getByRole("button", { name: "Sign in with Microsoft" });
    fireEvent.click(button);
    await waitFor(() => {
      expect(navigated).toHaveLength(1);
    });
    expect(navigated[0]).toContain("/tenant-1/oauth2/v2.0/authorize");
    expect(navigated[0]).toContain("code_challenge_method=S256");
    expect(navigated[0]).not.toContain("client_secret");
  });

  it("shows the signed-in name and Sign out instead of the button", () => {
    render(<AdminApp entraSignIn={signedInSignIn()} />);
    expect(screen.getByText("Ada Faculty")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in with Microsoft" })).toBeNull();
  });

  it("sends the session token to the exam-codes panel", async () => {
    const calls: Array<{ url: string; authorization: string | undefined }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
        calls.push({ url: String(url), authorization: init?.headers?.["authorization"] });
        return { ok: true, status: 200, json: async () => ({ examCodes: [] }) } as unknown as Response;
      }),
    );
    render(<AdminApp initialPath="/exam-codes" entraSignIn={signedInSignIn("panel-token-1")} />);

    await waitFor(() => {
      expect(calls.some((call) => call.url.endsWith("/exam-codes") && call.authorization === "Bearer panel-token-1")).toBe(true);
    });
  });

  it("sends the session token on GraphQL calls", async () => {
    const calls: Array<{ url: string; authorization: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { headers?: unknown }) => {
        const headers = init?.headers as { get?: (name: string) => string | null } | Record<string, string> | undefined;
        const authorization = headers !== undefined && typeof headers.get === "function"
          ? headers.get("authorization")
          : (headers as Record<string, string> | undefined)?.["authorization"];
        calls.push({ url: String(url), authorization });
        // Never resolves: this case asserts the out-going header only, and
        // the bank UI must not render from a made-up empty payload.
        return (await new Promise<never>(() => undefined)) as unknown as Response;
      }),
    );
    render(<AdminApp initialPath="/scenarios" entraSignIn={signedInSignIn("graphql-token-1")} />);

    await waitFor(() => {
      expect(calls.some((call) => call.authorization === "Bearer graphql-token-1")).toBe(true);
    });
  });
});
