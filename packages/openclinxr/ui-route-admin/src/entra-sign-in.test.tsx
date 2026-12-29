import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createHash } from "node:crypto";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEntraSignIn, MicrosoftSignInControl, MicrosoftSignInGate } from "@openclinxr/ui-route-admin/entra-sign-in";

// SIGN4: the admin app signs in with the authorization code flow and PKCE.
// Every case renders the public control; the token endpoint, storage and
// navigation are injected fakes, and no token value is printed.

const NOW_SECONDS = 1_700_000_000;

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

function fakeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  return `${encode({ alg: "RS256", typ: "JWT", kid: "test" })}.${encode(payload)}.test-signature`;
}

function fakeTokenEndpoint(response: { status?: number; body: Record<string, unknown> }) {
  const calls: Array<{ url: string; body: URLSearchParams }> = [];
  const fetchFn = (async (url: string | URL, init?: { body?: string }) => {
    calls.push({ url: String(url), body: new URLSearchParams(init?.body ?? "") });
    return {
      ok: (response.status ?? 200) >= 200 && (response.status ?? 200) < 300,
      status: response.status ?? 200,
      json: async () => response.body,
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

function makeSignIn(options: {
  storage?: ReturnType<typeof fakeStorage>;
  fetchFn?: typeof fetch;
  href?: string;
  navigate?: (url: string) => void;
  replaceUrl?: (url: string) => void;
}) {
  let fill = 11;
  return createEntraSignIn(
    {
      tenantId: "tenant-1",
      spaClientId: "spa-client-1",
      apiClientId: "api-client-1",
      authorityBaseUrl: "https://entra.example.test",
    },
    {
      storage: options.storage ?? fakeStorage(),
      fetchFn: options.fetchFn ?? (async () => {
        throw new Error("unexpected fetch");
      }),
      navigate: options.navigate ?? (() => undefined),
      replaceUrl: options.replaceUrl,
      href: options.href ?? "http://localhost:5173/",
      origin: "http://localhost:5173",
      now: () => NOW_SECONDS * 1000,
      randomBytes: (length: number) => {
        fill += 1;
        return new Uint8Array(length).fill(fill);
      },
      digestSha256Base64Url: async (text: string) => createHash("sha256").update(text, "utf8").digest("base64url"),
    },
  );
}

afterEach(() => {
  cleanup();
});

describe("MicrosoftSignInControl", () => {
  it("shows one sign-in button when signed out and starts PKCE without any client secret", async () => {
    const storage = fakeStorage();
    const navigated: string[] = [];
    const signIn = makeSignIn({ storage, navigate: (target) => navigated.push(target) });
    render(<MicrosoftSignInControl signIn={signIn} />);

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent).toBe("Sign in with Microsoft");

    fireEvent.click(buttons[0] as HTMLElement);
    await waitFor(() => {
      expect(navigated).toHaveLength(1);
    });

    const url = new URL(navigated[0] as string);
    expect(url.origin + url.pathname).toBe("https://entra.example.test/tenant-1/oauth2/v2.0/authorize");
    expect(url.searchParams.get("client_id")).toBe("spa-client-1");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:5173/");
    expect(url.searchParams.get("scope")).toContain("api://api-client-1/access");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.has("client_secret")).toBe(false);

    const pending = JSON.parse(storage.values.get("openclinxr.entra.pending") ?? "{}") as Record<string, string>;
    expect(typeof pending["verifier"]).toBe("string");
    expect(pending["verifier"]?.length).toBeGreaterThan(20);
    expect(url.searchParams.get("state")).toBe(pending["state"]);
    expect(url.searchParams.get("code_challenge")).toBe(
      createHash("sha256").update(pending["verifier"] as string, "utf8").digest("base64url"),
    );
  });

  it("exchanges the callback code with the PKCE verifier, then shows the name and Sign out", async () => {
    const accessToken = fakeJwt({ oid: "faculty-oid-1", exp: NOW_SECONDS + 600 });
    const idToken = fakeJwt({ name: "Ada Faculty", nonce: "test-nonce", exp: NOW_SECONDS + 600 });
    const endpoint = fakeTokenEndpoint({ body: { access_token: accessToken, id_token: idToken, expires_in: 600 } });
    const storage = fakeStorage({
      "openclinxr.entra.pending": JSON.stringify({ verifier: "test-verifier", state: "test-state", nonce: "test-nonce" }),
    });
    const replaced: string[] = [];
    const signIn = makeSignIn({
      storage,
      fetchFn: endpoint.fetchFn,
      href: "http://localhost:5173/?code=auth-code-1&state=test-state",
      replaceUrl: (url) => replaced.push(url),
    });
    render(<MicrosoftSignInControl signIn={signIn} />);

    expect(await screen.findByText("Ada Faculty")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in with Microsoft" })).toBeNull();

    expect(endpoint.calls).toHaveLength(1);
    const call = endpoint.calls[0] as { url: string; body: URLSearchParams };
    expect(call.url).toBe("https://entra.example.test/tenant-1/oauth2/v2.0/token");
    expect(call.body.get("grant_type")).toBe("authorization_code");
    expect(call.body.get("client_id")).toBe("spa-client-1");
    expect(call.body.get("code")).toBe("auth-code-1");
    expect(call.body.get("code_verifier")).toBe("test-verifier");
    expect(call.body.get("redirect_uri")).toBe("http://localhost:5173/");
    expect(call.body.has("client_secret")).toBe(false);

    expect(signIn.getAccessToken()).toBe(accessToken);
    const stored = JSON.parse(storage.values.get("openclinxr.entra.session") ?? "{}") as Record<string, unknown>;
    expect(stored["displayName"]).toBe("Ada Faculty");
    expect(storage.values.has("openclinxr.entra.pending")).toBe(false);
    expect(replaced).toHaveLength(1);
    expect(replaced[0]).not.toContain("auth-code-1");
  });

  it("restores a signed-in session from storage and clears it on Sign out", async () => {
    const accessToken = fakeJwt({ oid: "faculty-oid-1", exp: NOW_SECONDS + 600 });
    const storage = fakeStorage({
      "openclinxr.entra.session": JSON.stringify({ accessToken, displayName: "Ada Faculty", expiresAt: NOW_SECONDS + 600 }),
    });
    const signIn = makeSignIn({ storage });
    render(<MicrosoftSignInControl signIn={signIn} />);

    expect(screen.getByText("Ada Faculty")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("button", { name: "Sign in with Microsoft" })).toBeTruthy();
    expect(signIn.getAccessToken()).toBeUndefined();
    expect(storage.values.has("openclinxr.entra.session")).toBe(false);
  });

  it("treats an expired stored session as signed out", () => {
    const storage = fakeStorage({
      "openclinxr.entra.session": JSON.stringify({
        accessToken: fakeJwt({ oid: "x", exp: NOW_SECONDS - 10 }),
        displayName: "Ada Faculty",
        expiresAt: NOW_SECONDS - 10,
      }),
    });
    const signIn = makeSignIn({ storage });
    render(<MicrosoftSignInControl signIn={signIn} />);

    expect(screen.getByRole("button", { name: "Sign in with Microsoft" })).toBeTruthy();
    expect(screen.queryByText("Ada Faculty")).toBeNull();
    expect(signIn.getAccessToken()).toBeUndefined();
  });

  it("refuses a callback whose state does not match, without calling the token endpoint", async () => {
    const endpoint = fakeTokenEndpoint({ body: { access_token: fakeJwt({ exp: NOW_SECONDS + 600 }) } });
    const storage = fakeStorage({
      "openclinxr.entra.pending": JSON.stringify({ verifier: "test-verifier", state: "expected-state", nonce: "test-nonce" }),
    });
    const signIn = makeSignIn({
      storage,
      fetchFn: endpoint.fetchFn,
      href: "http://localhost:5173/?code=auth-code-1&state=wrong-state",
    });
    render(<MicrosoftSignInControl signIn={signIn} />);

    expect(await screen.findByText("Sign-in did not finish. Try again.")).toBeTruthy();
    expect(endpoint.calls).toHaveLength(0);
    expect(signIn.getAccessToken()).toBeUndefined();
  });

  it("shows the plain line and no session when the token endpoint refuses", async () => {
    const endpoint = fakeTokenEndpoint({ status: 400, body: { error: "invalid_grant" } });
    const storage = fakeStorage({
      "openclinxr.entra.pending": JSON.stringify({ verifier: "test-verifier", state: "test-state", nonce: "test-nonce" }),
    });
    const signIn = makeSignIn({
      storage,
      fetchFn: endpoint.fetchFn,
      href: "http://localhost:5173/?code=auth-code-1&state=test-state",
    });
    render(<MicrosoftSignInControl signIn={signIn} />);

    expect(await screen.findByText("Sign-in did not finish. Try again.")).toBeTruthy();
    expect(signIn.getAccessToken()).toBeUndefined();
    expect(screen.getByRole("button", { name: "Sign in with Microsoft" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("auth-code-1");
  });

  it("refuses an ID token whose nonce does not match the pending request", async () => {
    const endpoint = fakeTokenEndpoint({
      body: {
        access_token: fakeJwt({ oid: "faculty-oid-1", exp: NOW_SECONDS + 600 }),
        id_token: fakeJwt({ name: "Ada Faculty", nonce: "other-nonce", exp: NOW_SECONDS + 600 }),
      },
    });
    const storage = fakeStorage({
      "openclinxr.entra.pending": JSON.stringify({ verifier: "test-verifier", state: "test-state", nonce: "test-nonce" }),
    });
    const signIn = makeSignIn({
      storage,
      fetchFn: endpoint.fetchFn,
      href: "http://localhost:5173/?code=auth-code-1&state=test-state",
    });
    render(<MicrosoftSignInControl signIn={signIn} />);

    expect(await screen.findByText("Sign-in did not finish. Try again.")).toBeTruthy();
    expect(signIn.getAccessToken()).toBeUndefined();
  });
});

describe("createEntraSignIn settings", () => {
  it("exchanges the code once under React strict mode and shows a name with accents", async () => {
    const { calls, fetchFn } = fakeTokenEndpoint({
      body: {
        access_token: fakeJwt({ exp: NOW_SECONDS + 3600 }),
        id_token: fakeJwt({ nonce: "nonce-1", name: "Zoë Müller-Peña" }),
      },
    });
    const storage = fakeStorage({ "openclinxr.entra.pending": JSON.stringify({ verifier: "verifier-1", state: "state-1", nonce: "nonce-1" }) });
    const signIn = makeSignIn({ storage, fetchFn, href: "http://localhost:5173/?code=code-1&state=state-1", replaceUrl: () => undefined });
    render(<StrictMode><MicrosoftSignInControl signIn={signIn} /></StrictMode>);
    expect(await screen.findByText("Zoë Müller-Peña")).toBeTruthy();
    expect(calls).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("takes a cancelled sign-in out of the address", async () => {
    const replaced: string[] = [];
    const signIn = makeSignIn({ href: "http://localhost:5173/?error=access_denied&error_description=cancelled&state=state-1", replaceUrl: (url) => replaced.push(url) });
    render(<MicrosoftSignInControl signIn={signIn} />);
    expect((await screen.findByRole("alert")).textContent).toBe("Sign-in did not finish. Try again.");
    expect(replaced).toEqual(["http://localhost:5173/"]);
  });

  it("says when a sign-in has run out, and the gate keeps the open page until sign-out", async () => {
    vi.useFakeTimers();
    try {
      const session = JSON.stringify({ accessToken: "token-1", displayName: "Ada Faculty", expiresAt: NOW_SECONDS + 5 });
      const signIn = makeSignIn({ storage: fakeStorage({ "openclinxr.entra.session": session }) });
      render(<><MicrosoftSignInControl signIn={signIn} /><MicrosoftSignInGate signIn={signIn}>unsaved case</MicrosoftSignInGate></>);
      expect(screen.queryByRole("alert")).toBeNull();
      act(() => { vi.advanceTimersByTime(5000); });
      expect(screen.getByRole("alert").textContent).toBe("Your sign-in has ended. Sign in again.");
      expect(screen.getByRole("button", { name: "Sign in with Microsoft" })).toBeTruthy();
      expect(screen.getByText("unsaved case")).toBeTruthy();
      act(() => { signIn.signOut(); });
      expect(screen.queryByText("unsaved case")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("requires tenant, SPA client and API client ids", () => {
    const base = { tenantId: "tenant-1", spaClientId: "spa-1", apiClientId: "api-1" };
    expect(() => createEntraSignIn({ ...base, tenantId: " " })).toThrow("entra_tenant_id_required");
    expect(() => createEntraSignIn({ ...base, spaClientId: "" })).toThrow("entra_spa_client_id_required");
    expect(() => createEntraSignIn({ ...base, apiClientId: "" })).toThrow("entra_api_client_id_required");
  });

  it("keeps the session token only in the injected storage and memory", async () => {
    const token = fakeJwt({ oid: "faculty-oid-1", exp: NOW_SECONDS + 600 });
    const endpoint = fakeTokenEndpoint({ body: { access_token: token, expires_in: 600 } });
    const storage = fakeStorage({
      "openclinxr.entra.pending": JSON.stringify({ verifier: "v", state: "s", nonce: "n" }),
    });
    const signIn = makeSignIn({ storage, fetchFn: endpoint.fetchFn, href: "http://localhost:5173/?code=c&state=s" });
    const completed = await signIn.completeCallbackIfPresent();
    expect(completed?.displayName).toBe("Signed in");
    expect(signIn.getAccessToken()).toBe(token);
    const stored = JSON.parse(storage.values.get("openclinxr.entra.session") ?? "{}") as Record<string, unknown>;
    expect(stored["accessToken"]).toBe(token);
  });
});
