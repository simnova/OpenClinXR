import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  ACTIONLINT_VERSION,
  isSpineCommandLine,
  isWorkflowFile,
  parseActionlintVersion,
  runStepsInWorkflow,
  unmirroredMessages,
  workflowRunSteps,
} from "./workflows.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const OLD_AZURE_API = [
  "name: Azure API Build",
  "on: {push: {branches: [main]}}",
  "jobs:",
  "  build-and-smoke:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - name: Install dependencies",
  "        run: pnpm install --frozen-lockfile",
  "      - name: Build workspace packages the API imports",
  "        run: pnpm exec turbo run build --filter='@openclinxr/api^...'",
  "      - name: Build + smoke Azure API bundle",
  "        run: pnpm --filter @openclinxr/api run smoke:azure",
  "      - name: Build + smoke Azure App Service bundle (hosted Node server with the exam room)",
  "        run: pnpm --filter @openclinxr/api run smoke:azure-node",
  "",
].join("\n");

describe("workflows parity: every run: command in CI is mirrored by a push", () => {
  it("the real workflows contain no unmirrored run commands", () => {
    const offenders = unmirroredMessages(workflowRunSteps());
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("the old azure-api.yml (turbo filter build plus the two smokes) fails parity, with the fix named", () => {
    const offenders = unmirroredMessages(runStepsInWorkflow(".github/workflows/azure-api.yml", OLD_AZURE_API));
    expect(offenders).toHaveLength(3);
    const text = offenders.join("\n");
    expect(text).toContain("turbo run build --filter='@openclinxr/api^...'");
    expect(text).toContain("smoke:azure");
    expect(text).toContain("smoke:azure-node");
    expect(text).toContain("move the command into a spine check");
    // The install step in the same old file is named set-up and is not flagged.
    expect(text).not.toContain("pnpm install");
  });

  it("spine invocations pass under any step name; named set-up steps pass", () => {
    const text = [
      "name: X",
      "jobs:",
      "  j:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Spine shard suite",
      "        run: pnpm spine --shard suite",
      "      - name: Install dependencies",
      "        run: pnpm install --frozen-lockfile",
      "      - name: Materialize store-held assets",
      "        run: pnpm assets:materialize --from git --strict",
      "      - name: Install Playwright chromium (actor check drives a real browser)",
      "        run: pnpm exec playwright install chromium",
      "      - name: Thinning policy",
      "        run: pnpm exec tsx tools/thinning/check-thinning.ts --base origin/main",
      "",
    ].join("\n");
    expect(unmirroredMessages(runStepsInWorkflow(".github/workflows/ci.yml", text))).toEqual([]);
  });

  it("an unnamed non-spine run step is flagged", () => {
    const text = "name: X\njobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n      - run: pnpm exec turbo run build\n";
    const offenders = unmirroredMessages(runStepsInWorkflow(".github/workflows/x.yml", text));
    expect(offenders).toHaveLength(1);
    expect(offenders[0]).toContain("turbo run build");
  });

  it("the spine command detector accepts the forms the workflows and hooks use", () => {
    expect(isSpineCommandLine("pnpm spine --only hosted-api")).toBe(true);
    expect(isSpineCommandLine("pnpm spine --shard suite")).toBe(true);
    expect(isSpineCommandLine("env SPINE_AFFECTED_BASE=origin/main pnpm spine")).toBe(true);
    expect(isSpineCommandLine("pnpm --filter @openclinxr/api run smoke:azure")).toBe(false);
    expect(isSpineCommandLine("pnpm exec turbo run build --filter='@openclinxr/api^...'")).toBe(false);
  });
});

describe("actionlint version pinning", () => {
  it("parses the version out of actionlint --version output", () => {
    expect(parseActionlintVersion(ACTIONLINT_VERSION)).toBe(ACTIONLINT_VERSION);
    expect(parseActionlintVersion("actionlint 1.7.7\nsome other text 2.0.0")).toBe("1.7.7");
    expect(parseActionlintVersion("no version here")).toBeUndefined();
  });

  it("the docker tag in actionlint.yml and the mise pin are the version this check uses", () => {
    const dockerTag = /rhysd\/actionlint:([0-9][0-9A-Za-z.-]*)/.exec(
      readFileSync(join(REPO_ROOT, ".github/workflows/actionlint.yml"), "utf8"),
    )?.[1];
    expect(dockerTag).toBe(ACTIONLINT_VERSION);
    const misePin = /^\s*actionlint\s*=\s*"([^"]+)"/m.exec(readFileSync(join(REPO_ROOT, "mise.toml"), "utf8"))?.[1];
    expect(misePin).toBe(ACTIONLINT_VERSION);
  });
});

describe("ci.yml caches: fallback restore keys, saves only from push to main", () => {
  type CacheStep = { uses: string; condition: string; key: string; restoreKeys: string[] };

  function cacheSteps(): CacheStep[] {
    const doc = parse(readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8")) as {
      jobs?: Record<string, { steps?: unknown }>;
    } | null;
    const steps: CacheStep[] = [];
    for (const def of Object.values(doc?.jobs ?? {})) {
      if (!Array.isArray(def?.steps)) continue;
      for (const step of def.steps as Record<string, unknown>[]) {
        const uses = typeof step["uses"] === "string" ? step["uses"] : "";
        if (!uses.startsWith("actions/cache")) continue;
        const withBlock = (step["with"] ?? {}) as Record<string, unknown>;
        steps.push({
          uses,
          condition: typeof step["if"] === "string" ? step["if"] : "",
          key: typeof withBlock["key"] === "string" ? withBlock["key"] : "",
          restoreKeys:
            typeof withBlock["restore-keys"] === "string"
              ? (withBlock["restore-keys"] as string).split("\n").map((line) => line.trim()).filter(Boolean)
              : [],
        });
      }
    }
    return steps;
  }

  it("every restore falls back to a shorter prefix of its key, Turbo included down to the job prefix", () => {
    const restores = cacheSteps().filter((s) => s.uses.startsWith("actions/cache/restore@"));
    expect(restores.length).toBeGreaterThan(0);
    for (const step of restores) {
      const fallback = step.restoreKeys.some((rk) => rk.endsWith("-") && rk.length < step.key.length && step.key.startsWith(rk));
      expect(fallback, `${step.key} has no restore-key fallback`).toBe(true);
    }
    const turbo = restores.filter((s) => s.key.startsWith("turbo-"));
    expect(turbo.length).toBeGreaterThan(0);
    for (const step of turbo) expect(step.restoreKeys.at(-1)).toMatch(/^turbo-\$\{\{ runner\.os \}\}-(unit|suite)-$/);
  });

  it("no cache save can run from a pull request, and no combined cache step saves implicitly", () => {
    const steps = cacheSteps();
    expect(steps.some((s) => s.uses === "actions/cache@v4")).toBe(false);
    const saves = steps.filter((s) => s.uses.startsWith("actions/cache/save@"));
    expect(saves.length).toBeGreaterThan(0);
    for (const step of saves) {
      expect(step.condition, `${step.key} save is not push-to-main only`).toContain("github.event_name == 'push'");
      expect(step.condition).toContain("refs/heads/main");
    }
  });

  it("each job keeps its own Turbo entry, so neither loses its test results to the other", () => {
    const turboSaves = cacheSteps().filter((s) => s.uses.startsWith("actions/cache/save@") && s.key.startsWith("turbo-"));
    expect(turboSaves.length).toBeGreaterThan(1);
    expect(new Set(turboSaves.map((s) => s.key)).size).toBe(turboSaves.length);
  });

  it("an entry that is already saved is not built and saved again", () => {
    const others = cacheSteps().filter((s) => s.uses.startsWith("actions/cache/save@") && !s.key.startsWith("turbo-"));
    expect(others.length).toBeGreaterThan(0);
    for (const step of others) expect(step.condition, step.key).toContain("outputs.cache-hit != 'true'");
  });
});

describe("isWorkflowFile", () => {
  it("matches workflow files only", () => {
    expect(isWorkflowFile(".github/workflows/ci.yml")).toBe(true);
    expect(isWorkflowFile(".github/workflows/azure-api.yaml")).toBe(true);
    expect(isWorkflowFile(".github/workflows/README.md")).toBe(false);
    expect(isWorkflowFile("apps/api/tsdown.config.ts")).toBe(false);
  });
});
