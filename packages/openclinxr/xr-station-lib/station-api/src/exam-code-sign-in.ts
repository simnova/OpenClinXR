/**
 * Exam-code sign-in gate for the learner browser (SIGN3).
 *
 * The page is public, so no API token is ever built into it. When the API
 * refuses token-less calls (hosted mode) and no learner token is held, this
 * gate shows one large "Enter your exam code" field first and resolves only
 * after the code signs in. The token lives in memory and sessionStorage —
 * never in an address and never in localStorage. In local mode the probe
 * succeeds token-less and no screen appears, so local work is unchanged.
 */

const TOKEN_STORAGE_KEY = "openclinxr.examCodeToken";
const INVALID_CODE_LINE = "That code did not work. Check it and try again.";
/** The code may be right: say so when the server, not the code, is the problem. */
const SERVER_TROUBLE_LINE = "The exam server is not answering. Try again in a moment.";
const TOO_MANY_TRIES_LINE = "Too many tries. Wait a minute.";

export type ExamCodeTokenStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type ExamCodeTokenStore = {
  get(): string | undefined;
  set(token: string): void;
  clear(): void;
};

function defaultStorage(): ExamCodeTokenStorage | null {
  try {
    const storage = (globalThis as { sessionStorage?: ExamCodeTokenStorage }).sessionStorage;
    return storage ?? null;
  } catch {
    return null;
  }
}

/** Memory-first token store backed by sessionStorage when available. */
export function createExamCodeTokenStore(storage?: ExamCodeTokenStorage | null): ExamCodeTokenStore {
  const backing = storage === undefined ? defaultStorage() : storage;
  let memory: string | undefined;
  try {
    memory = backing?.getItem(TOKEN_STORAGE_KEY) ?? undefined;
  } catch {
    memory = undefined;
  }
  return {
    get: () => memory,
    set: (token) => {
      memory = token;
      try {
        backing?.setItem(TOKEN_STORAGE_KEY, token);
      } catch {
        // Blocked site data: the in-memory copy still serves this page.
      }
    },
    clear: () => {
      memory = undefined;
      try {
        backing?.removeItem(TOKEN_STORAGE_KEY);
      } catch {
        // Blocked site data: nothing else to clear.
      }
    },
  };
}

/** The slice of an element the screen uses, so tests can pass a fake document. */
export type ExamCodeScreenElement = {
  textContent: string | null;
  value?: string;
  disabled?: boolean;
  style: { cssText: string };
  appendChild(child: ExamCodeScreenElement): unknown;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event: { preventDefault(): void }) => void): void;
  remove?: () => void;
  focus?: () => void;
};

export type ExamCodeScreenDocument = {
  createElement(tag: string): ExamCodeScreenElement;
  body?: ExamCodeScreenElement | null;
};

export type ExamCodeSignInGateOptions = {
  baseUrl: string;
  fetch?: typeof fetch;
  store?: ExamCodeTokenStore;
  doc?: ExamCodeScreenDocument;
  parent?: ExamCodeScreenElement;
};

export type ExamCodeSignInGate = {
  /** Resolves when the exam may start: local mode, a held token, or a completed code sign-in. */
  ready: Promise<void>;
  getAccessToken(): string | undefined;
};

function removeElement(element: ExamCodeScreenElement, parent: ExamCodeScreenElement | undefined): void {
  if (typeof element.remove === "function") {
    element.remove();
    return;
  }
  const siblings = (parent as unknown as { children?: ExamCodeScreenElement[] } | undefined)?.children;
  if (siblings) {
    const index = siblings.indexOf(element);
    if (index >= 0) siblings.splice(index, 1);
  }
}

export function createExamCodeSignInGate(options: ExamCodeSignInGateOptions): ExamCodeSignInGate {
  const baseUrl = options.baseUrl.replace(/\/$/, "");
  const fetcher = options.fetch ?? fetch;
  const store = options.store ?? createExamCodeTokenStore();
  const doc = options.doc ?? ((globalThis as { document?: ExamCodeScreenDocument }).document);
  const parent = options.parent ?? doc?.body ?? undefined;

  let resolveReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  const probe = async (): Promise<boolean> => {
    if (baseUrl.length === 0) {
      return true;
    }
    try {
      const token = store.get();
      const response = await fetcher(`${baseUrl}/providers/health`, {
        method: "GET",
        ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
      });
      if (response.ok) {
        return true;
      }
      return response.status !== 401;
    } catch {
      // An unreachable API must not hang the page with a screen it cannot use.
      return true;
    }
  };

  const mountScreen = (): void => {
    if (!doc || !parent) {
      resolveReady();
      return;
    }
    const container = doc.createElement("div");
    container.style.cssText = "position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#101418;z-index:1000;padding:24px;";
    const form = doc.createElement("form");
    form.style.cssText = "display:flex;flex-direction:column;gap:16px;max-width:480px;width:100%;";
    const heading = doc.createElement("h1");
    heading.textContent = "Enter your exam code";
    heading.style.cssText = "color:#ffffff;font-size:32px;margin:0;text-align:center;";
    const input = doc.createElement("input");
    input.setAttribute("type", "text");
    input.setAttribute("aria-label", "Exam code");
    input.setAttribute("placeholder", "XXXX-XXXX");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("autocapitalize", "characters");
    input.setAttribute("spellcheck", "false");
    input.style.cssText = "font-size:28px;padding:18px;text-align:center;letter-spacing:2px;text-transform:uppercase;";
    const errorLine = doc.createElement("p");
    errorLine.setAttribute("role", "alert");
    errorLine.textContent = "";
    errorLine.style.cssText = "color:#ffb4a2;min-height:24px;margin:0;text-align:center;font-size:18px;";
    const button = doc.createElement("button");
    button.setAttribute("type", "submit");
    button.textContent = "Sign in";
    button.style.cssText = "font-size:22px;padding:16px;cursor:pointer;";

    let submitting = false;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (submitting) {
        return;
      }
      submitting = true;
      input.disabled = true;
      button.disabled = true;
      errorLine.textContent = "";
      void (async () => {
        try {
          const response = await fetcher(`${baseUrl}/exam-codes/sign-in`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ code: input.value ?? "" }),
          });
          if (!response.ok) {
            const text = await response.text().catch(() => "");
            errorLine.textContent = text.includes(TOO_MANY_TRIES_LINE)
              ? TOO_MANY_TRIES_LINE
              : response.status === 401 ? INVALID_CODE_LINE : SERVER_TROUBLE_LINE;
            return;
          }
          const body = (await response.json()) as { accessToken?: unknown };
          if (typeof body.accessToken !== "string" || body.accessToken.length === 0) {
            errorLine.textContent = SERVER_TROUBLE_LINE;
            return;
          }
          store.set(body.accessToken);
          removeElement(container, parent);
          resolveReady();
        } catch {
          errorLine.textContent = SERVER_TROUBLE_LINE;
        } finally {
          submitting = false;
          input.disabled = false;
          button.disabled = false;
        }
      })();
    });

    form.appendChild(heading);
    form.appendChild(input);
    form.appendChild(errorLine);
    form.appendChild(button);
    container.appendChild(form);
    parent.appendChild(container);
    input.focus?.();
  };

  void (async () => {
    if (await probe()) {
      resolveReady();
      return;
    }
    store.clear();
    mountScreen();
  })();

  return {
    ready,
    getAccessToken: () => store.get(),
  };
}
