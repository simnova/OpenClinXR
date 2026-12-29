import { createHmac, randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { adminGraphqlDocumentByOperationName } from "@openclinxr/graphql/documents";

// The bundle decides hosted vs local from the environment at start-up and
// refuses a missing, short or repo-default secret in hosted mode. Give the
// smoke its own fresh random test secret when none usable is set, then send a
// matching admin token so the same script passes in local and hosted modes
// alike. The token is minted and verified inside this one process, so the
// fallback secret never needs to be a known value.
const configuredSecret = process.env["OPENCLINXR_AUTH_SECRET"];
if (!configuredSecret || configuredSecret.length < 32 || configuredSecret === "openclinxr-local-dev-hmac-secret-v1") {
  process.env["OPENCLINXR_AUTH_SECRET"] = randomBytes(32).toString("hex");
}
const smokeSecret = process.env["OPENCLINXR_AUTH_SECRET"] as string;

function mintSmokeAdminToken(secret: string): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ sub: "azure_smoke_admin", role: "admin", learnerId: "learner_001", iat: now, exp: now + 3600 }),
    "utf8",
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = createHmac("sha256", secret).update(signingInput, "utf8").digest("base64url");
  return `${signingInput}.${signature}`;
}

const smokeAuthHeaders = { authorization: `Bearer ${mintSmokeAdminToken(smokeSecret)}` };

type ApiBundle = {
  createOpenClinXrApiStartup: () => {
    startUp: () => {
      fetch: (request: Request) => Response | Promise<Response>;
    };
  };
};

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bundleUrl = pathToFileURL(path.join(appDir, "deploy/dist/index.js")).href;
const createStationRunQueueSnapshotDocument = adminGraphqlDocumentByOperationName("CreateStationRunQueueSnapshot").source;
const stationRunQueueSnapshotsDocument = adminGraphqlDocumentByOperationName("StationRunQueueSnapshots").source;
const bundle = await import(bundleUrl) as ApiBundle;
const startup = bundle.createOpenClinXrApiStartup().startUp();
const response = await startup.fetch(new Request("http://localhost/health", { headers: smokeAuthHeaders }));

if (response.status !== 200) {
  throw new Error(`Azure bundle smoke expected /health to return 200, got ${response.status}`);
}

const body = await response.json() as { ok?: boolean; service?: string };
if (body.ok !== true || body.service !== "openclinxr-api") {
  throw new Error(`Azure bundle smoke received unexpected /health payload: ${JSON.stringify(body)}`);
}

const timingResponse = await startup.fetch(new Request("http://localhost/exam-blueprints/step2cs-seed/timing-plan", { headers: smokeAuthHeaders }));
if (timingResponse.status !== 200) {
  throw new Error(`Azure bundle smoke expected timing plan to return 200, got ${timingResponse.status}`);
}

const timingPlan = await timingResponse.json() as {
  stationWindows?: unknown[];
  breakCheckpoints?: unknown[];
  totalStationTimeSeconds?: number;
};

if (timingPlan.stationWindows?.length !== 12 || timingPlan.breakCheckpoints?.length !== 3 || timingPlan.totalStationTimeSeconds !== 18720) {
  throw new Error(`Azure bundle smoke received unexpected timing plan payload: ${JSON.stringify(timingPlan)}`);
}

const queueResponse = await startup.fetch(new Request("http://localhost/exam-blueprints/step2cs-seed/station-run-queue", { headers: smokeAuthHeaders }));
if (queueResponse.status !== 200) {
  throw new Error(`Azure bundle smoke expected station run queue to return 200, got ${queueResponse.status}`);
}

const stationRunQueue = await queueResponse.json() as {
  canStartLearnerExam?: boolean;
  stationQueue?: unknown[];
  summary?: {
    activationReady?: number;
    draftBlocked?: number;
  };
};

if (
  stationRunQueue.canStartLearnerExam !== false
  || stationRunQueue.stationQueue?.length !== 12
  || stationRunQueue.summary?.activationReady !== 1
  || stationRunQueue.summary?.draftBlocked !== 11
) {
  throw new Error(`Azure bundle smoke received unexpected station run queue payload: ${JSON.stringify(stationRunQueue)}`);
}

const snapshotResponse = await startup.fetch(new Request("http://localhost/exam-blueprints/step2cs-seed/station-run-queue/snapshots", {
  method: "POST",
  headers: { "content-type": "application/json", ...smokeAuthHeaders },
  body: JSON.stringify({
    snapshotId: "queue_snapshot_azure_smoke_001",
    createdAt: "2026-05-03T17:15:00.000Z",
    reviewerId: "azure_smoke",
  }),
}));
if (snapshotResponse.status !== 201) {
  throw new Error(`Azure bundle smoke expected station run queue snapshot to return 201, got ${snapshotResponse.status}`);
}

const snapshot = await snapshotResponse.json() as {
  snapshotId?: string;
  reviewerId?: string;
  queue?: {
    canStartLearnerExam?: boolean;
    stationQueue?: unknown[];
  };
};

if (
  snapshot.snapshotId !== "queue_snapshot_azure_smoke_001"
  || snapshot.reviewerId !== "azure_smoke"
  || snapshot.queue?.canStartLearnerExam !== false
  || snapshot.queue?.stationQueue?.length !== 12
) {
  throw new Error(`Azure bundle smoke received unexpected station run queue snapshot payload: ${JSON.stringify(snapshot)}`);
}

const snapshotsResponse = await startup.fetch(new Request("http://localhost/exam-blueprints/step2cs-seed/station-run-queue/snapshots", { headers: smokeAuthHeaders }));
if (snapshotsResponse.status !== 200) {
  throw new Error(`Azure bundle smoke expected station run queue snapshot list to return 200, got ${snapshotsResponse.status}`);
}

const snapshots = await snapshotsResponse.json() as unknown[];
if (!Array.isArray(snapshots)) {
  throw new Error(`Azure bundle smoke received non-array station run queue snapshot list: ${JSON.stringify(snapshots)}`);
}

const graphqlCreateResponse = await startup.fetch(new Request("http://localhost/admin/graphql", {
  method: "POST",
  headers: { "content-type": "application/json", ...smokeAuthHeaders },
  body: JSON.stringify({
    query: createStationRunQueueSnapshotDocument,
    operationName: "CreateStationRunQueueSnapshot",
    variables: {
      input: {
        snapshotId: "queue_snapshot_azure_graphql_001",
        createdAt: "2026-05-03T20:00:00.000Z",
        reviewerId: "azure_graphql_smoke",
      },
    },
  }),
}));

if (graphqlCreateResponse.status !== 200) {
  throw new Error(`Azure bundle smoke expected GraphQL snapshot create to return 200, got ${graphqlCreateResponse.status}`);
}

const graphqlCreate = await graphqlCreateResponse.json() as {
  errors?: unknown[];
  data?: {
    createStationRunQueueSnapshot?: {
      snapshotId?: string;
      reviewerId?: string;
      queue?: {
        blueprintId?: string;
        totalStationTimeSeconds?: number;
        breakCheckpoints?: unknown[];
        stationQueue?: Array<{
          stationOrder?: number;
          timing?: {
            doorway?: { durationSeconds?: number };
            encounter?: { durationSeconds?: number };
            note?: { durationSeconds?: number };
          };
        }>;
        summary?: {
          activationReady?: number;
          draftBlocked?: number;
        };
      };
    };
  };
};

const createdGraphqlSnapshot = graphqlCreate.data?.createStationRunQueueSnapshot;
if (
  graphqlCreate.errors
  || createdGraphqlSnapshot?.snapshotId !== "queue_snapshot_azure_graphql_001"
  || createdGraphqlSnapshot.reviewerId !== "azure_graphql_smoke"
  || createdGraphqlSnapshot.queue?.blueprintId !== "blueprint_openclinxr_step2cs_style_seed_v1"
  || createdGraphqlSnapshot.queue.totalStationTimeSeconds !== 18720
  || createdGraphqlSnapshot.queue.breakCheckpoints?.length !== 3
  || createdGraphqlSnapshot.queue.stationQueue?.length !== 12
  || createdGraphqlSnapshot.queue.stationQueue[0]?.timing?.doorway?.durationSeconds !== 60
  || createdGraphqlSnapshot.queue.stationQueue[0]?.timing?.encounter?.durationSeconds !== 900
  || createdGraphqlSnapshot.queue.stationQueue[0]?.timing?.note?.durationSeconds !== 600
  || createdGraphqlSnapshot.queue.summary?.activationReady !== 1
  || createdGraphqlSnapshot.queue.summary.draftBlocked !== 11
) {
  throw new Error(`Azure bundle smoke received unexpected GraphQL snapshot create payload: ${JSON.stringify(graphqlCreate)}`);
}

const graphqlListResponse = await startup.fetch(new Request("http://localhost/admin/graphql", {
  method: "POST",
  headers: { "content-type": "application/json", ...smokeAuthHeaders },
  body: JSON.stringify({
    query: stationRunQueueSnapshotsDocument,
    operationName: "StationRunQueueSnapshots",
    variables: { blueprintId: "blueprint_openclinxr_step2cs_style_seed_v1" },
  }),
}));

if (graphqlListResponse.status !== 200) {
  throw new Error(`Azure bundle smoke expected GraphQL snapshot list to return 200, got ${graphqlListResponse.status}`);
}

const graphqlList = await graphqlListResponse.json() as {
  errors?: unknown[];
  data?: {
    stationRunQueueSnapshots?: Array<{
      snapshotId?: string;
      reviewerId?: string;
      queue?: {
        totalStationTimeSeconds?: number;
        stationQueue?: unknown[];
      };
    }>;
  };
};

const listedGraphqlSnapshot = graphqlList.data?.stationRunQueueSnapshots?.find(
  (candidateSnapshot) => candidateSnapshot.snapshotId === "queue_snapshot_azure_graphql_001",
);

if (
  graphqlList.errors
  || !listedGraphqlSnapshot
  || listedGraphqlSnapshot.reviewerId !== "azure_graphql_smoke"
  || listedGraphqlSnapshot.queue?.totalStationTimeSeconds !== 18720
  || listedGraphqlSnapshot.queue.stationQueue?.length !== 12
) {
  throw new Error(`Azure bundle smoke received unexpected GraphQL snapshot list payload: ${JSON.stringify(graphqlList)}`);
}

console.log("Azure bundle smoke passed");
