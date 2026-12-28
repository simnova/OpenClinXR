import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * IS-91 Clause D: moved from packages/openclinxr/stations/render-parity/src/parity-dispatch-contract.test.ts.
 * Compares the parity dispatcher in this package to a local mirror (no cross-package reads).
 */

type SpecLike = {
  parity?: unknown;
  cameraOverride?: unknown;
  calib?: unknown;
  masks?: unknown;
  strandHair?: unknown;
  swatchCard?: unknown;
  advancedHair?: unknown;
  rigOverride?: { hdri?: unknown } | null;
} & Record<string, unknown>;

/** Mirror of parity-lab-entry.ts isParitySpec (same eight keys). */
function readsAsParity(spec: SpecLike): boolean {
  return (
    spec.parity != null ||
    spec.cameraOverride != null ||
    spec.calib != null ||
    spec.masks === true ||
    spec.strandHair === true ||
    spec.swatchCard != null ||
    spec.advancedHair != null ||
    spec.rigOverride?.hdri != null
  );
}

type MirrorTarget = (spec: SpecLike) => void;

/** Mirror of parity-lab-entry.ts dispatchLabBoot (same body). */
function dispatchMirror(
  spec: SpecLike,
  targets: { lab: MirrorTarget; parity: MirrorTarget },
): void {
  if (readsAsParity(spec)) {
    targets.parity(spec);
  } else {
    targets.lab(spec);
  }
}

function stripComments(src: string): string {
  let out = "";
  let i = 0;
  const n = src.length;
  let sq = false;
  let dq = false;
  let tpl = false;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (sq) {
      out += c;
      if (c === "\\") {
        out += d ?? "";
        i += 2;
        continue;
      }
      if (c === "'") sq = false;
      i += 1;
      continue;
    }
    if (dq) {
      out += c;
      if (c === "\\") {
        out += d ?? "";
        i += 2;
        continue;
      }
      if (c === '"') dq = false;
      i += 1;
      continue;
    }
    if (tpl) {
      out += c;
      if (c === "\\") {
        out += d ?? "";
        i += 2;
        continue;
      }
      if (c === "`") tpl = false;
      i += 1;
      continue;
    }
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") i += 1;
      out += "\n";
      continue;
    }
    if (c === "/" && d === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }
    if (c === "'") {
      sq = true;
      out += c;
      i += 1;
      continue;
    }
    if (c === '"') {
      dq = true;
      out += c;
      i += 1;
      continue;
    }
    if (c === "`") {
      tpl = true;
      out += c;
      i += 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

function normaliseBody(body: string): string {
  const toks = stripComments(body).match(/[A-Za-z0-9_$]+|[^A-Za-z0-9_$\s]/g) ?? [];
  return toks.join(" ");
}

function extractBody(src: string, fnName: string): string {
  const clean = stripComments(src);
  const m = new RegExp(`function\\s+${fnName}\\b`).exec(clean);
  if (!m || m.index === undefined) throw new Error(`function ${fnName} not found`);
  const i = m.index + m[0].length;
  const parenOpen = clean.indexOf("(", i);
  if (parenOpen < 0) throw new Error(`function ${fnName}: no param list`);
  let depth = 0;
  let j = parenOpen;
  for (; j < clean.length; j += 1) {
    if (clean[j] === "(") depth += 1;
    else if (clean[j] === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  if (depth !== 0) throw new Error(`function ${fnName}: unbalanced params`);
  const braceOpen = clean.indexOf("{", j);
  if (braceOpen < 0) throw new Error(`function ${fnName}: no body brace`);
  let bdepth = 0;
  for (let k = braceOpen; k < clean.length; k += 1) {
    if (clean[k] === "{") bdepth += 1;
    else if (clean[k] === "}") {
      bdepth -= 1;
      if (bdepth === 0) return clean.slice(braceOpen, k + 1);
    }
  }
  throw new Error(`function ${fnName}: unbalanced body`);
}

describe("parity dispatcher mirror (xr-scene owned, IS-91 Clause D)", () => {
  const entrySrc = readFileSync(new URL("./parity-lab-entry.ts", import.meta.url), "utf8");
  const selfSrc = readFileSync(new URL(import.meta.url), "utf8");

  it("isParitySpec vs readsAsParity bodies match", () => {
    const a = normaliseBody(extractBody(entrySrc, "isParitySpec"));
    const b = normaliseBody(extractBody(selfSrc, "readsAsParity"));
    expect(
      b,
      "parity-lab-entry.ts isParitySpec must match readsAsParity mirror: change both in same commit (LAB-PARITY-DEDUPE tsk_fc8765e10b4f4f53)",
    ).toBe(a);
  });

  it("dispatchLabBoot vs dispatchMirror bodies match (up to the paired predicate name)", () => {
    const canon = (s: string): string =>
      s.replace(/\bisParitySpec\b/g, "PRED").replace(/\breadsAsParity\b/g, "PRED");
    const a = canon(normaliseBody(extractBody(entrySrc, "dispatchLabBoot")));
    const b = canon(normaliseBody(extractBody(selfSrc, "dispatchMirror")));
    expect(
      b,
      "parity-lab-entry.ts dispatchLabBoot must match dispatchMirror mirror: change both in same commit (LAB-PARITY-DEDUPE tsk_fc8765e10b4f4f53)",
    ).toBe(a);
  });
});
