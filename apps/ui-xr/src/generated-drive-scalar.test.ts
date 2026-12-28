import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Drive channels are prose parsed by keyword match — one of three shipped literals silently
 * resolves to null (#362).
 *
 * Moved here from packages/openclinxr/xr-runtime-state/src/ (IS-91): this test owns the
 * ui-xr resolver and scans ui-xr source. It stays in the owning app to avoid cross-package
 * fs reads.
 *
 * SCOPE (D4). Pure code-path test: no renderer, no booted scene, no GLB read. It asserts that
 * every drive-channel prose string in the app tree resolves to a number, nothing about how it looks.
 *
 * NOT TESTED. Whether the dead channel is visible to a learner. Non-literal drive sources.
 * Coverage of other packages beyond this app.
 */

const APP_SRC_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)));
const SELF = resolve(fileURLToPath(import.meta.url));
const RESOLVER_MODULE = join(APP_SRC_ROOT, "generated-drive-scalar.ts");

const DRIVE_CHANNELS = ["locomotion", "gaze", "gazeAversion", "lipSync", "lipSyncViseme"];
const FIELD_ASSIGNMENT_RE = new RegExp(
  `\\b(${DRIVE_CHANNELS.join("|")})\\s*:\\s*("[^"\\n]*"|\\{[^}]*\\})`,
  "g",
);
const LABEL_RE = /\blabel\s*:\s*"([^"]*)"/;

type DriveProseHit = { literal: string; file: string };

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
      !entry.name.endsWith(".d.ts")
    ) {
      out.push(full);
    }
  }
  return out;
}

/** Every drive-channel prose string in this app's source: legacy `channel: "..."` literals and `label: "..."` beside a scalar. */
function enumerateDriveChannelProse(): DriveProseHit[] {
  const hits: DriveProseHit[] = [];
  for (const file of walkSourceFiles(APP_SRC_ROOT)) {
    if (file === SELF || file === RESOLVER_MODULE) {
      continue;
    }
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(FIELD_ASSIGNMENT_RE)) {
      const value = match[2] ?? "";
      const literal = value.startsWith('"')
        ? (JSON.parse(value) as string)
        : (LABEL_RE.exec(value)?.[1] ?? null);
      if (literal !== null) {
        hits.push({ literal, file });
      }
    }
  }
  return hits;
}

async function requireResolver(): Promise<(value: unknown) => number | null> {
  const specifier = "./generated-drive-scalar.js";
  const mod = (await import(/* @vite-ignore */ specifier).catch(() => null)) as {
    generatedDriveScalar?: unknown;
  } | null;
  const resolver =
    typeof mod?.generatedDriveScalar === "function"
      ? (mod.generatedDriveScalar as (value: unknown) => number | null)
      : null;
  if (resolver === null) {
    throw new Error("apps/ui-xr/src/generated-drive-scalar.ts must export generatedDriveScalar");
  }
  return resolver;
}

describe("generated drive channels resolve to a scalar, never a silent null (#362)", () => {
  const proseHits = enumerateDriveChannelProse();

  it("(NET) source scan finds at least 3 drive-channel prose strings in the tree", () => {
    const distinct = new Set(proseHits.map((hit) => hit.literal));
    expect(distinct.size, `drive-channel prose found: ${[...distinct].join(" | ")}`).toBeGreaterThanOrEqual(3);
  });

  it(
    "(RED flipped) every drive-channel prose string in the tree resolves to a non-null scalar",
    async () => {
      const resolver = await requireResolver();
      const dead = proseHits.filter((hit) => resolver(hit.literal) === null);
      expect(
        dead,
        `drive-channel prose resolving to null is a silently dead channel: ${dead.map((d) => d.literal).join(" | ")}`,
      ).toEqual([]);
    },
  );

  it("(COUNTERWEIGHT) a synthetic literal present in no keyword list still resolves non-null", async () => {
    const resolver = await requireResolver();

    expect(
      resolver("on parental worry from case"),
      'synthetic literal "on parental worry from case" must degrade to a scalar, not null',
    ).not.toBeNull();
  });
});
