import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { chromium } from "playwright";
import {
  affectedContext,
  type Check,
  fail,
  logMode,
  relevanceForTargets,
  REPO,
  runTurboBuild,
  workspacePackagesOrEmpty,
} from "../lib.js";

/**
 * Browser-page `window`: every use below runs inside a Playwright page
 * (`page.evaluate` / `page.waitForFunction`), where `window` exists. Node's
 * types omit it and this file must not pull in lib.dom (see
 * tools/openclinxr/evidence/browser-dom.d.ts for why), so it is declared
 * module-local as unknown and refined at each use site.
 */
declare const window: unknown;

const DIST = join(REPO, "apps/ui-xr/dist");
const SCENARIO = "ed_chest_pain_priority_v1";
const BUNDLE = "ed_chest_pain_encounter_v1:learner-runtime-bundle:v1";
const ACTOR_PATH = "/generated-humanoids/mpfb-gown-ed-robert-hayes.glb";
const ACTOR_ID = "patient";

const MIME: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".glb": "model/gltf-binary",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

const ACTOR_LOD_TIER_FRAGMENT = "/lod/mpfb-gown-ed-robert-hayes/tiers/";

type Obs = {
  bundleId: unknown;
  match: { selectedScenarioId?: unknown; bundleScenarioId?: unknown; matches?: unknown } | null;
  evidence: {
    failedCount?: unknown;
    fallbackActiveCount?: unknown;
    pendingCount?: unknown;
    loadedCount?: unknown;
    assets?: Array<{ assetId?: unknown; assetPath?: unknown; status?: unknown; fallbackActive?: unknown }>;
  } | null;
  actorGlbStatus: number;
  actorTierGlbStatus: number;
  actorTierGlbUrl: string;
  pageErrors: string[];
};

/** The dist file for a request path, or null when it leaves the dist folder. */
export function resolveActorDistFile(requestPath: string): string | null {
  if (requestPath.includes("\0") || requestPath.includes("\\")) return null;
  const target = join(DIST, requestPath.slice(1));
  const rel = relative(DIST, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return target;
}

function serve(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      try {
        let path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
        if (path === "/") path = "/index.html";
        const file = resolveActorDistFile(path);
        if (file === null) {
          res.writeHead(404);
          res.end("no");
          return;
        }
        const data = await readFile(file);
        res.writeHead(200, { "content-type": MIME[extname(path)] ?? "application/octet-stream" });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end("no");
      }
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as { port: number }).port }));
  });
}

async function driveActor(withholdGlb: boolean): Promise<Obs> {
  if (!existsSync(join(DIST, "index.html"))) fail("ui-xr dist missing; build must run first");
  const { server, port } = await serve();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(`pageerror: ${error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error") pageErrors.push(`console: ${message.text()}`);
    });
    let actorGlbStatus = 0;
    let actorTierGlbStatus = 0;
    let actorTierGlbUrl = "";
    if (withholdGlb) {
      await page.route(`**${ACTOR_PATH}`, (route) => void route.abort());
      await page.route(`**${ACTOR_LOD_TIER_FRAGMENT}*.glb`, (route) => void route.abort());
    } else {
      page.on("response", (response) => {
        if (response.url().endsWith(ACTOR_PATH)) actorGlbStatus = response.status();
        if (response.url().includes(ACTOR_LOD_TIER_FRAGMENT) && response.url().endsWith(".glb")) {
          actorTierGlbStatus = response.status();
          actorTierGlbUrl = response.url();
        }
      });
    }
    await page.goto(`http://127.0.0.1:${port}/?scenarioId=${SCENARIO}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => {
        const evidence = (window as unknown as Record<string, { pendingCount?: number; loadedCount?: number }>)[
          "__openClinXrSceneAssetEvidence"
        ];
        return !!evidence && (evidence.pendingCount ?? 1) === 0 && (evidence.loadedCount ?? 0) > 0;
      },
      undefined, // page-function argument; options are the third parameter
      { timeout: 180_000 }, // GitHub runners render WebGL in software
    );
    const bundleId = await page.evaluate(
      () => (window as unknown as Record<string, unknown>).__openClinXrSelectedRuntimeAssetBundleId,
    );
    const match = (await page.evaluate(
      () => (window as unknown as Record<string, unknown>).__openClinXrRuntimeBundleScenarioMatch,
    )) as Obs["match"];
    const evidence = (await page.evaluate(
      () => (window as unknown as Record<string, unknown>).__openClinXrSceneAssetEvidence,
    )) as Obs["evidence"];
    return { bundleId, match, evidence, actorGlbStatus, actorTierGlbStatus, actorTierGlbUrl, pageErrors };
  } finally {
    await browser.close();
    server.close();
  }
}

function assertActor(obs: Obs): void {
  if (obs.bundleId !== BUNDLE) fail(`bundle ${String(obs.bundleId)} != requested ${BUNDLE}`);
  if (obs.match?.matches !== true) fail(`bundle/scenario mismatch ${JSON.stringify(obs.match)}`);
  if (obs.match.selectedScenarioId !== SCENARIO || obs.match.bundleScenarioId !== SCENARIO) {
    fail(`requested scenario ${SCENARIO} is not the one loaded`);
  }
  // Scene-evidence assertions come before the raw HTTP status: the evidence
  // entry is the product contract (fallback vs loaded), the status is auxiliary.
  const entry = obs.evidence?.assets?.find((asset) => asset.assetPath === ACTOR_PATH);
  if (!entry) fail(`scene evidence has no entry for ${ACTOR_PATH}`);
  if (entry.assetId !== ACTOR_ID) fail(`actor entry ${String(entry.assetId)} != requested ${ACTOR_ID}`);
  if (entry.status !== "loaded") fail(`actor entry status ${String(entry.status)}`);
  if (entry.fallbackActive !== false) fail("primitive fallback active for the expected actor");
  if (obs.evidence?.failedCount !== 0 || obs.evidence?.fallbackActiveCount !== 0) {
    fail(`scene failures present: failed=${String(obs.evidence?.failedCount)} fallback=${String(obs.evidence?.fallbackActiveCount)}`);
  }
  // LOD-by-distance loads the spawn-distance tier, not the full GLB, when its catalog ships;
  // the evidence entry keeps the full-asset identity either way. Either byte source proves the load.
  if (obs.actorGlbStatus !== 200 && obs.actorTierGlbStatus !== 200) {
    fail(`expected actor GLB ${ACTOR_PATH} status ${obs.actorGlbStatus} (tier ${obs.actorTierGlbUrl} status ${obs.actorTierGlbStatus})`);
  }
  if (obs.pageErrors.length > 0) fail(`page errors: ${obs.pageErrors[0]?.slice(0, 300)}`);
}

export const actorCheck: Check = {
  name: "actor",
  risk: "The requested patient does not load and a placeholder is shown instead.",
  run: async () => {
    const ctx = affectedContext();
    if (ctx.base !== undefined && ctx.globalReason === undefined) {
      const packages = workspacePackagesOrEmpty();
      const rel =
        packages.length === 0
          ? { relevant: true, reason: "workspace graph unavailable; running" }
          : relevanceForTargets(ctx.changed, packages, ["@openclinxr/ui-xr"]);
      if (!rel.relevant) {
        logMode("actor", "skipped", `base=${ctx.base} changed=${ctx.changed.length} ${rel.reason}`);
        return;
      }
      logMode("actor", "affected", `base=${ctx.base} ${rel.reason}`);
      // Affected build may have skipped ui-xr when only a public asset
      // changed; the browser check serves apps/ui-xr/dist, so build it.
      await runTurboBuild(["@openclinxr/ui-xr"], "actor");
    } else if (ctx.base !== undefined) {
      logMode("actor", "full", `base=${ctx.base} global change ${ctx.globalReason}`);
    } else {
      logMode("actor", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }
    assertActor(await driveActor(false));
  },
  plant: async () => {
    // Planted break: withhold the actor GLB. The plant is only honest if the
    // observation actually shows the fallback shape AND the thrown message is
    // the fallback/status assertion, not the raw HTTP status line.
    const obs = await driveActor(true);
    const entry = obs.evidence?.assets?.find((asset) => asset.assetPath === ACTOR_PATH);
    const failedCount = obs.evidence?.failedCount;
    const fallbackCount = obs.evidence?.fallbackActiveCount;
    const fallbackShown =
      entry?.fallbackActive === true ||
      (entry?.status !== undefined && entry.status !== "loaded") ||
      (typeof failedCount === "number" && failedCount > 0) ||
      (typeof fallbackCount === "number" && fallbackCount > 0);
    if (!fallbackShown) fail("plant is inert: withholding the actor GLB produced no fallback observation");
    try {
      assertActor(obs);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/primitive fallback active|scene failures present|actor entry status/.test(message)) {
        fail(`withheld actor GLB was caught for the wrong reason (expected the fallback/status assertion, got: ${message})`);
      }
      return;
    }
    fail("withheld actor GLB was NOT caught");
  },
};
