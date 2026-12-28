/**
 * P2: the refused screen is tested against the REAL page markup — the
 * apps/ui-xr index.html shell plus the exact innerHTML template main.ts
 * builds the station page from — parsed by a minimal DOM, instead of a
 * fake document assembled from paintRefusedScreen's own selectors. If the
 * page markup renames an element, these assertions fail.
 *
 * Moved here from packages/openclinxr/xr-scene/src/built-bundle-play.test.ts
 * (IS-91): the test belongs to ui-xr because it reads ui-xr's own page shell
 * and page template.
 */
import { readFileSync } from "node:fs";
import {
  builtBundlePlay,
} from "@openclinxr/xr-scene";
import { describe, expect, it } from "vitest";


const LEARNER_REFUSAL_MESSAGE = "This case is not ready yet. Ask your faculty.";
const API = "http://127.0.0.1:3100";
const CASE_ID = "f4_built_case_v1";

function initDeps(overrides: Record<string, unknown> = {}) {
  return {
    apiBaseUrl: API,
    scenarioId: CASE_ID,
    facultyPreview: false,
    authored: () => true,
    title: () => "F4 built case",
    scenario: () => ({ environment: { environmentId: "ob_triage_room_v1", name: "OB triage" } }),
    view: () => ({
      title: "startup title", chiefConcern: "concern", initialVitals: "vitals", interruption: "",
      stageAriaLabel: "stage", canvasAriaLabel: "canvas",
    }),
    initialDialogueText: () => "I feel unwell today.",
    stationId: () => "station_f4",
    useBundle: () => undefined,
    recordPhase: () => undefined,
    fetchFn: (async () => ({ ok: false, status: 409, json: async () => ({ error: LEARNER_REFUSAL_MESSAGE }) }) as Response) as typeof fetch,
    ...overrides,
  };
}

type MiniEl = {
  tag: string;
  id: string;
  classes: Set<string>;
  children: MiniEl[];
  parent: MiniEl | null;
  text: string;
  style: { display: string };
  hidden: boolean;
  disabled: boolean;
  classList: { add: (c: string) => void; contains: (c: string) => boolean };
  getText: () => string;
  setText: (t: string) => void;
  setInnerHTML: (h: string) => void;
  getInnerHTML: () => string;
};

function makeMiniEl(tag: string, attrs: Map<string, string>, parent: MiniEl | null): MiniEl {
  const el: MiniEl = {
    tag: tag.toLowerCase(),
    id: attrs.get("id") ?? "",
    classes: new Set((attrs.get("class") ?? "").split(/\s+/u).filter(Boolean)),
    children: [],
    parent,
    text: "",
    style: { display: "" },
    hidden: attrs.has("hidden"),
    disabled: attrs.has("disabled"),
    classList: {
      add: (c: string) => { el.classes.add(c); },
      contains: (c: string) => el.classes.has(c),
    },
    getText: () => el.text + el.children.map((child) => child.getText()).join(""),
    setText: (t: string) => { el.children = []; el.text = t; },
    setInnerHTML: (h: string) => { el.children = []; el.text = h; },
    getInnerHTML: () => el.text + el.children.map((child) => child.getInnerHTML()).join(""),
  };
  Object.defineProperty(el, "textContent", { get: () => el.getText(), set: (t: string) => { el.setText(t); } });
  Object.defineProperty(el, "innerHTML", { get: () => el.getInnerHTML(), set: (h: string) => { el.setInnerHTML(h); } });
  return el;
}

const MINI_VOID = new Set(["input", "br", "img", "link", "meta", "hr"]);

function parseMiniHtml(html: string): MiniEl {
  const root = makeMiniEl("document", new Map(), null);
  let current = root;
  const tagRe = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:\s*=\s*"[^"]*")?)*)\s*(\/?)>/gu;
  let last = 0;
  for (const match of html.matchAll(tagRe)) {
    const text = html.slice(last, match.index);
    if (current !== root) current.text += text;
    last = match.index + match[0].length;
    const [, closing, rawTag, rawAttrs, selfClose] = match as unknown as [string, string, string, string, string];
    const tag = rawTag.toLowerCase();
    if (closing === "/") {
      let node: MiniEl | null = current;
      while (node !== null && node !== root && node.tag !== tag) node = node.parent;
      if (node !== null && node !== root) current = node.parent ?? root;
      continue;
    }
    const attrs = new Map<string, string>();
    for (const attr of rawAttrs.matchAll(/([\w-]+)(?:\s*=\s*"([^"]*)")?/gu)) {
      attrs.set(attr[1]!, attr[2] ?? "");
    }
    const el = makeMiniEl(tag, attrs, current);
    current.children.push(el);
    if (selfClose !== "/" && !MINI_VOID.has(tag)) current = el;
  }
  return root;
}

function miniMatchesSimple(el: MiniEl, simple: string): boolean {
  const parts = simple.match(/([a-zA-Z][\w-]*)|([#.])([\w-]+)/gu) ?? [];
  let matchedAny = false;
  for (const part of parts) {
    matchedAny = true;
    if (part[0] === "#") { if (el.id !== part.slice(1)) return false; }
    else if (part[0] === ".") { if (!el.classes.has(part.slice(1))) return false; }
    else if (el.tag !== part.toLowerCase()) { return false; }
  }
  return matchedAny;
}

function miniMatchesChain(el: MiniEl, chain: string[]): boolean {
  if (!miniMatchesSimple(el, chain[chain.length - 1]!)) return false;
  let ancestor = el.parent;
  for (let i = chain.length - 2; i >= 0; i -= 1) {
    while (ancestor !== null && !miniMatchesSimple(ancestor, chain[i]!)) ancestor = ancestor.parent;
    if (ancestor === null) return false;
    ancestor = ancestor.parent;
  }
  return true;
}

function queryMiniAll(root: MiniEl, selector: string): MiniEl[] {
  const groups = selector.split(",").map((g) => g.trim()).filter(Boolean);
  const found: MiniEl[] = [];
  const visit = (el: MiniEl): void => {
    for (const child of el.children) {
      if (groups.some((group) => miniMatchesChain(child, group.split(/\s+/u).filter(Boolean)))) found.push(child);
      visit(child);
    }
  };
  visit(root);
  return found;
}

function stripTemplateExpressions(template: string): string {
  let out = "";
  let i = 0;
  while (i < template.length) {
    if (template[i] === "$" && template[i + 1] === "{") {
      let depth = 1;
      i += 2;
      while (i < template.length && depth > 0) {
        const c = template[i]!;
        if (c === "`") {
          i += 1;
          while (i < template.length && template[i] !== "`") {
            if (template[i] === "$" && template[i + 1] === "{") { depth += 1; i += 2; }
            else if (template[i] === "}") { depth -= 1; i += 1; if (depth === 0) break; }
            else { i += 1; }
          }
          if (depth === 0) break;
          i += 1;
        } else if (c === "{") { depth += 1; i += 1; }
        else if (c === "}") { depth -= 1; i += 1; }
        else if (c === '"' || c === "'") {
          const quote = c;
          i += 1;
          while (i < template.length && template[i] !== quote) { if (template[i] === "\\") { i += 1; } i += 1; }
          i += 1;
        } else { i += 1; }
      }
    } else {
      out += template[i];
      i += 1;
    }
  }
  return out;
}

/** The real station page: index.html shell + main.ts's own page template. */
function realPageDocument(): { doc: Document; q: (sel: string) => MiniEl | undefined; qa: (sel: string) => MiniEl[] } {
  const indexHtml = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const mainSource = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  const marker = "app.innerHTML = `";
  const start = mainSource.indexOf(marker);
  if (start < 0) throw new Error("main.ts page template not found");
  const templateStart = start + marker.length;
  const templateEnd = mainSource.indexOf("\n`;", templateStart);
  if (templateEnd < 0) throw new Error("main.ts page template end not found");
  const template = stripTemplateExpressions(mainSource.slice(templateStart, templateEnd));
  const root = parseMiniHtml(indexHtml);
  const app = queryMiniAll(root, "#app")[0]!;
  const fragment = parseMiniHtml(template);
  for (const child of fragment.children) {
    child.parent = app;
    app.children.push(child);
  }
  const doc = {
    querySelector: (sel: string) => queryMiniAll(root, sel)[0] ?? null,
    querySelectorAll: (sel: string) => queryMiniAll(root, sel),
  } as unknown as Document;
  return {
    doc,
    q: (sel: string) => queryMiniAll(root, sel)[0],
    qa: (sel: string) => queryMiniAll(root, sel),
  };
}

describe("P2 refused screen (real ui-xr page markup)", () => {
  it("learner refused screen on the real page markup: title + generic message only, one centred page, clock/trace/note/Enter VR/stage hidden", async () => {
    const { doc, q } = realPageDocument();
    const outcome = await builtBundlePlay.initialize(initDeps() as never);
    expect(outcome).toBe("refused-learner");
    builtBundlePlay.paintRefusal(doc);
    expect(q("header h1")!.getText()).toBe("F4 built case");
    expect(q("#explicit-case-message")!.getText()).toBe(LEARNER_REFUSAL_MESSAGE);
    expect(q("#explicit-case-message")!.getText()).not.toContain("damaged");
    expect(q("#station-canvas")!.hidden).toBe(true);
    expect(q(".stage")!.hidden).toBe(true);
    expect(q("#trace-actions")!.getInnerHTML()).toBe("");
    expect(q(".trace-panel")!.hidden).toBe(true);
    expect(q("#patient-note-text")!.hidden).toBe(true);
    expect(q("#enter-xr-button")!.hidden).toBe(true);
    expect(q("#enter-xr-button")!.disabled).toBe(true);
    expect(q(".timer-row")!.hidden).toBe(true);
    expect(q(".timer-row")!.style.display).toBe("none");
    expect(q(".stage")!.style.display).toBe("none");
    expect(q("#room-placeholder-note")!.hidden).toBe(true);
    expect(q("#doorway-eyebrow")!.hidden).toBe(true);
    expect(q("footer")!.hidden).toBe(true);
    expect(q("#station-clock")!.getText()).toBe("00:00");
    expect(q(".station-shell")!.classList.contains("refused-learner")).toBe(true);
  });

  it("faculty refused screen on the real page markup keeps the room and shows the precise message", async () => {
    const { doc, q } = realPageDocument();
    const outcome = await builtBundlePlay.initialize(initDeps({
      facultyPreview: true,
      fetchFn: (async () => ({
        ok: true,
        status: 200,
        json: async () => ({ play: "refused_preview", reason: "damaged_bundle", message: "A built file is damaged. Build the patient and room again." }),
      }) as Response) as typeof fetch,
    }) as never);
    expect(outcome).toBe("refused-preview");
    builtBundlePlay.paintRefusal(doc);
    expect(q("#explicit-case-message")!.getText()).toContain("damaged");
    expect(q("#station-canvas")!.hidden).toBe(false);
    expect(q(".stage")!.hidden).toBe(false);
    expect(q(".station-shell")!.classList.contains("refused-learner")).toBe(false);
  });
});
