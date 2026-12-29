/**
 * Physics clinical touch — arena palpation page.
 *
 * Runs the palpation scenario through the real Rapier adapter at the fixed
 * step, draws the hand joints and the fixed abdomen/table colliders as a
 * plain 2D side view, records the input log of every run, and replays it
 * to compare checkpoint checksums. Arena only: live physics never ships in
 * a production app (MADR 0030/0031), and nothing here is scoring evidence.
 */

import {
  DEFAULT_CHECKPOINT_INTERVAL,
  DEFAULT_PALPATION_SITES,
  FIXED_DT,
  PHYSICS_TOUCH_PROMOTION,
  RapierRealAdapter,
  accumulateFrameTime,
  appendTickInput,
  bakedTransformsCaptureAllowed,
  buildPalpationInputLog,
  consumeTick,
  createFixedStepAccumulator,
  createInputLog,
  getTickInput,
  hashState,
  initRapier,
  inputLogLength,
  isRapierInitialized,
  listTickInputs,
  liveEngineProductionAllowed,
  rapierEngineVersion,
  replayFromSnapshot,
  replayInputLog,
  runtimePromotionAllowed,
  type InputLog,
  type PalpationConfig,
  type PhysicsAdapter,
  type PhysicsArtifactMeta,
  type PhysicsStateSnapshot,
  type PhysicsTickInput,
  type SnapshotChecksum,
} from "@openclinxr/physics-touch-contract";
import { parsePhysicsTouchRunFile } from "./parse-run-file.js";
import {
  buildPhysicsTouchRunFile,
  compareChecksums,
  type ChecksumComparison,
} from "./run-file.js";
import "./page.css";

const SCENARIO_TICKS = 180;

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`missing element #${id}`);
  return found as T;
}

const canvas = element<HTMLCanvasElement>("view");

function require2dContext(target: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = target.getContext("2d");
  if (context === null) throw new Error("canvas 2d context unavailable");
  return context;
}

const ctx = require2dContext(canvas);
const runStatus = element("run-status");
const tickValue = element("tick-value");
const recordedValue = element("recorded-value");
const checkpointValue = element("checkpoint-value");
const engineStatus = element("engine-status");
const playBtn = element<HTMLButtonElement>("play-btn");
const pauseBtn = element<HTMLButtonElement>("pause-btn");
const stepBtn = element<HTMLButtonElement>("step-btn");
const restartBtn = element<HTMLButtonElement>("restart-btn");
const replayBtn = element<HTMLButtonElement>("replay-btn");
const downloadBtn = element<HTMLButtonElement>("download-btn");
const restoreBtn = element<HTMLButtonElement>("restore-btn");
const replayVerdict = element("replay-verdict");
const restoreResult = element("restore-result");
const loadVerdict = element("load-verdict");
const checkpointsList = element("checkpoints");
const gatePanel = element("gate-panel");
const pressureInput = element<HTMLInputElement>("pressure");
const pressureValue = element("pressure-value");
const seedInput = element<HTMLInputElement>("seed");
const restoreTickInput = element<HTMLInputElement>("restore-tick");
const openRunInput = element<HTMLInputElement>("open-run");

/** Create a fresh Rapier adapter to replay a recorded run under its own seed. */
function createReplayAdapter(seed: number): PhysicsAdapter {
  return new RapierRealAdapter(seed);
}

/** Base64-encode snapshot bytes the same way the replay module hashes them. */
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function buildScenario(pressure: number): InputLog {
  const config: PalpationConfig = {
    ticks: SCENARIO_TICKS,
    forcePeak: 0.8 * pressure,
    sites: DEFAULT_PALPATION_SITES.map((site) => ({
      ...site,
      forceLevel: Math.min(1, Math.max(0, site.forceLevel * pressure)),
    })),
    dwellTicks: 30,
    transitionTicks: 15,
  };
  return buildPalpationInputLog(config);
}

let adapter: PhysicsAdapter | undefined;
let scenarioLog: InputLog = createInputLog();
let recordedLog: InputLog = createInputLog();
let runCheckpoints: SnapshotChecksum[] = [];
let snapshots = new Map<number, PhysicsStateSnapshot>();
let acc = createFixedStepAccumulator();
let runSeed = 42;
let runPressure = 1;
let currentEntry: PhysicsTickInput | null = null;
let playing = false;
let finished = false;
let rafId = 0;
let lastTimestamp = 0;

// ---------------------------------------------------------------------------
// Drawing: 2D side view (x horizontal, y vertical). Points are the hand
// joints from the current input-log entry; rectangles are the adapter's
// fixed abdomen and table colliders. No person model.
// ---------------------------------------------------------------------------

const VIEW = { width: 720, height: 420, xMin: -0.45, xMax: 0.45, yMin: 0.05, yMax: 0.95 };

function toX(x: number): number {
  return 40 + ((x - VIEW.xMin) / (VIEW.xMax - VIEW.xMin)) * (VIEW.width - 60);
}

function toY(y: number): number {
  return VIEW.height - 30 - ((y - VIEW.yMin) / (VIEW.yMax - VIEW.yMin)) * (VIEW.height - 50);
}

function drawScene(entry: PhysicsTickInput | null): void {
  ctx.clearRect(0, 0, VIEW.width, VIEW.height);

  // Exam table collider (centre y 0.3, half-height 0.05).
  ctx.fillStyle = "#d8cfc0";
  ctx.fillRect(toX(-1), toY(0.35), toX(1) - toX(-1), toY(0.25) - toY(0.35));
  ctx.fillStyle = "#333";
  ctx.font = "12px system-ui";
  ctx.fillText("exam table (fixed)", toX(0.28), toY(0.3));

  // Abdomen skin line: fixed collider outline (centre 0, 0.5; half 0.15 × 0.12).
  ctx.strokeStyle = "#a33";
  ctx.lineWidth = 2;
  ctx.strokeRect(toX(-0.15), toY(0.62), toX(0.15) - toX(-0.15), toY(0.38) - toY(0.62));
  ctx.fillStyle = "#a33";
  ctx.fillText("skin line (fixed abdomen collider)", toX(-0.15), toY(0.62) - 8);

  // Palpation site targets.
  ctx.strokeStyle = "#666";
  ctx.lineWidth = 1;
  for (const site of DEFAULT_PALPATION_SITES) {
    const sx = toX(site.targetPosition.x);
    const sy = toY(site.targetPosition.y);
    ctx.beginPath();
    ctx.moveTo(sx - 6, sy);
    ctx.lineTo(sx + 6, sy);
    ctx.moveTo(sx, sy - 6);
    ctx.lineTo(sx, sy + 6);
    ctx.stroke();
  }
  ctx.fillStyle = "#666";
  ctx.fillText("× palpation sites", toX(-0.44), toY(0.92));

  if (entry === null) {
    ctx.fillStyle = "#333";
    ctx.fillText("ready — press Play or Step", toX(-0.44), toY(0.12));
    return;
  }

  // Hand joints from the input log entry.
  const byId = new Map(entry.jointPoses.map((pose) => [pose.jointId, pose.position]));
  const wrist = byId.get("wrist");
  ctx.strokeStyle = "#26a";
  ctx.lineWidth = 2;
  for (const tipId of ["index_tip", "middle_tip"]) {
    const tip = byId.get(tipId);
    if (wrist !== undefined && tip !== undefined) {
      ctx.beginPath();
      ctx.moveTo(toX(wrist.x), toY(wrist.y));
      ctx.lineTo(toX(tip.x), toY(tip.y));
      ctx.stroke();
    }
  }
  for (const pose of entry.jointPoses) {
    ctx.beginPath();
    ctx.arc(toX(pose.position.x), toY(pose.position.y), 5, 0, Math.PI * 2);
    ctx.fillStyle = pose.jointId === "wrist" ? "#26a" : "#2a6";
    ctx.fill();
    ctx.fillStyle = "#333";
    ctx.fillText(pose.jointId, toX(pose.position.x) + 8, toY(pose.position.y) - 6);
  }

  ctx.fillStyle = "#333";
  ctx.fillText(
    `tick ${entry.tick} · pinch ${entry.pinchStrength.toFixed(2)} · ${entry.contactRegionId ?? "no contact"}`,
    12,
    20,
  );
}

// ---------------------------------------------------------------------------
// Panels
// ---------------------------------------------------------------------------

function renderStatus(): void {
  runStatus.textContent = finished
    ? "finished"
    : playing
      ? "playing"
      : inputLogLength(recordedLog) > 0
        ? "paused"
        : "ready";
  tickValue.textContent = currentEntry === null ? "–" : String(currentEntry.tick);
  recordedValue.textContent = String(inputLogLength(recordedLog));
  checkpointValue.textContent = String(runCheckpoints.length);
}

function renderCheckpoints(): void {
  checkpointsList.replaceChildren(
    ...runCheckpoints.map((checkpoint) => {
      const item = document.createElement("li");
      item.textContent = `tick ${checkpoint.tick}: ${checkpoint.sha256.slice(0, 12)}…`;
      item.title = checkpoint.sha256;
      return item;
    }),
  );
}

function renderGatePanel(): void {
  const allowed = (value: boolean): string => (value ? "allowed" : "not allowed");
  const rows: Array<[string, string]> = [
    ["Live engine in production apps", allowed(liveEngineProductionAllowed)],
    ["Baked poses (offline transforms) in production", allowed(bakedTransformsCaptureAllowed)],
    ["Promotion to production runtime", allowed(runtimePromotionAllowed)],
    ["Governing MADRs", PHYSICS_TOUCH_PROMOTION.governingMadrs.join(", ")],
    ["Determinism scope", PHYSICS_TOUCH_PROMOTION.determinismScope],
    [
      "Not evidence for",
      PHYSICS_TOUCH_PROMOTION.notEvidenceFor.join(", "),
    ],
  ];
  gatePanel.replaceChildren(
    ...rows.flatMap(([term, value]) => {
      const dt = document.createElement("dt");
      dt.textContent = term;
      const dd = document.createElement("dd");
      dd.textContent = value;
      return [dt, dd];
    }),
  );
}

function renderEngineStatus(): void {
  const meta: PhysicsArtifactMeta | undefined = adapter?.meta;
  engineStatus.textContent =
    `engine: ${meta?.engineId ?? "rapier"} ${rapierEngineVersion()} · ` +
    `initialized: ${String(isRapierInitialized())} · fixed step: ${FIXED_DT.toFixed(4)} s (1/60) · ` +
    `adapter ${meta?.generatorVersion ?? ""} · seed ${runSeed}`;
}

// ---------------------------------------------------------------------------
// Run control
// ---------------------------------------------------------------------------

function stopPlayback(): void {
  playing = false;
  if (rafId !== 0) cancelAnimationFrame(rafId);
  rafId = 0;
}

function finishRun(): void {
  stopPlayback();
  finished = true;
  renderStatus();
}

function stepEntry(entry: PhysicsTickInput): void {
  if (adapter === undefined) return;
  adapter.step(entry);
  recordedLog = appendTickInput(recordedLog, entry);
  currentEntry = getTickInput(recordedLog, entry.tick) ?? entry;

  if (entry.tick % DEFAULT_CHECKPOINT_INTERVAL === 0) {
    runCheckpoints.push({
      tick: entry.tick,
      sha256: hashState(bytesToBase64(adapter.takeSnapshotBytes())),
    });
    snapshots.set(entry.tick, adapter.takeSnapshot());
    renderCheckpoints();
  }

  drawScene(currentEntry);
  renderStatus();
}

function stepNextFromScenario(): boolean {
  const tick = acc.currentTick;
  const entry = scenarioLog.entries[tick];
  if (entry === undefined) {
    finishRun();
    return false;
  }
  consumeTick(acc);
  stepEntry(entry);
  return true;
}

function playbackLoop(timestamp: number): void {
  if (!playing) return;
  const frameDt = Math.min((timestamp - lastTimestamp) / 1000, 0.1);
  lastTimestamp = timestamp;
  const steps = accumulateFrameTime(acc, frameDt);
  for (let i = 0; i < steps; i++) {
    if (!stepNextFromScenario()) return;
  }
  rafId = requestAnimationFrame(playbackLoop);
}

function restartRun(): void {
  stopPlayback();
  const seedNumber = Number(seedInput.value);
  runSeed = Number.isInteger(seedNumber) ? seedNumber : 42;
  const pressureNumber = Number(pressureInput.value);
  runPressure = Number.isFinite(pressureNumber) ? pressureNumber : 1;
  adapter = new RapierRealAdapter(runSeed);
  scenarioLog = buildScenario(runPressure);
  recordedLog = createInputLog();
  runCheckpoints = [];
  snapshots = new Map();
  acc = createFixedStepAccumulator();
  currentEntry = null;
  finished = false;
  replayVerdict.textContent = "";
  restoreResult.textContent = "";
  loadVerdict.textContent = "";
  drawScene(null);
  renderCheckpoints();
  renderStatus();
  renderEngineStatus();
}

function comparisonSummary(label: string, comparison: ChecksumComparison): string {
  const differing = comparison.rows.filter((row) => !row.match);
  if (comparison.identical) {
    return `${label} identical: every checkpoint checksum matches (${comparison.rows.length} checkpoints).`;
  }
  const first = differing[0];
  return (
    `${label} mismatch: ${differing.length} of ${comparison.rows.length} checkpoints differ` +
    (first !== undefined ? ` (first at tick ${first.tick})` : "") +
    "."
  );
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

playBtn.addEventListener("click", () => {
  if (adapter === undefined) return;
  if (finished) restartRun();
  playing = true;
  lastTimestamp = performance.now();
  rafId = requestAnimationFrame(playbackLoop);
  renderStatus();
});

pauseBtn.addEventListener("click", () => {
  stopPlayback();
  renderStatus();
});

stepBtn.addEventListener("click", () => {
  stopPlayback();
  if (finished) return;
  stepNextFromScenario();
  if (!finished && acc.currentTick >= scenarioLog.entries.length) finishRun();
  renderStatus();
});

restartBtn.addEventListener("click", restartRun);

pressureInput.addEventListener("input", () => {
  pressureValue.textContent = `${Number(pressureInput.value).toFixed(2)}×`;
});

replayBtn.addEventListener("click", () => {
  if (inputLogLength(recordedLog) === 0) {
    replayVerdict.textContent = "Nothing recorded yet — run or step first.";
    return;
  }
  stopPlayback();
  const scratch = createReplayAdapter(runSeed);
  const trace = replayInputLog(scratch, recordedLog, DEFAULT_CHECKPOINT_INTERVAL);
  replayVerdict.textContent = comparisonSummary(
    "Replay",
    compareChecksums(runCheckpoints, trace.result.checksums),
  );
});

restoreBtn.addEventListener("click", () => {
  const target = Number(restoreTickInput.value);
  if (!Number.isInteger(target)) {
    restoreResult.textContent = "Enter a snapshot tick to go back to.";
    return;
  }
  const snapshot = snapshots.get(target);
  if (snapshot === undefined || adapter === undefined) {
    restoreResult.textContent = `No snapshot at tick ${target} (snapshots are taken every ${DEFAULT_CHECKPOINT_INTERVAL} ticks).`;
    return;
  }
  stopPlayback();

  // Verify post-restore checksums on a scratch adapter first.
  const scratch = createReplayAdapter(runSeed);
  const resumed = replayFromSnapshot(
    scratch,
    snapshot,
    recordedLog,
    target,
    DEFAULT_CHECKPOINT_INTERVAL,
  );
  const expected = runCheckpoints.filter((c) => c.tick > target);
  const comparison = compareChecksums(expected, resumed.checksums);

  // Restore the live run at that tick so Play/Step continues from there.
  adapter.applySnapshot(snapshot);
  let truncated = createInputLog();
  for (const entry of listTickInputs(recordedLog)) {
    if (entry.tick <= target) truncated = appendTickInput(truncated, entry);
  }
  recordedLog = truncated;
  runCheckpoints = runCheckpoints.filter((c) => c.tick <= target);
  snapshots = new Map([...snapshots].filter(([tick]) => tick <= target));
  acc = createFixedStepAccumulator();
  acc.currentTick = target + 1;
  finished = false;
  currentEntry = getTickInput(recordedLog, target) ?? null;

  const verdict = comparison.identical
    ? `Restored to tick ${target}; post-restore checksums identical (${comparison.rows.length} checkpoints). Press Play or Step to continue.`
    : `Restored to tick ${target}; post-restore ${comparisonSummary("checksums", comparison)}`;
  restoreResult.textContent = verdict;
  drawScene(currentEntry);
  renderCheckpoints();
  renderStatus();
});

downloadBtn.addEventListener("click", () => {
  if (adapter === undefined || inputLogLength(recordedLog) === 0) {
    replayVerdict.textContent = "Nothing recorded yet — run or step first.";
    return;
  }
  const runFile = buildPhysicsTouchRunFile({
    engineId: adapter.meta.engineId,
    engineVersion: rapierEngineVersion(),
    adapterGeneratorVersion: adapter.meta.generatorVersion,
    seed: runSeed,
    pressure: runPressure,
    fixedDt: FIXED_DT,
    checkpointInterval: DEFAULT_CHECKPOINT_INTERVAL,
    inputLog: { entries: [...listTickInputs(recordedLog)] },
    checksums: runCheckpoints,
  });
  const blob = new Blob([`${JSON.stringify(runFile, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "physics-touch-run.json";
  link.click();
  URL.revokeObjectURL(url);
});

openRunInput.addEventListener("change", () => {
  void (async () => {
    const file = openRunInput.files?.[0];
    if (file === undefined) return;
    const text = await file.text();
    const parsed = parsePhysicsTouchRunFile(text);
    if (!parsed.ok) {
      loadVerdict.textContent = `Could not open run: ${parsed.error}.`;
      return;
    }
    stopPlayback();
    const run = parsed.run;
    runSeed = run.seed;
    runPressure = run.pressure;
    seedInput.value = String(run.seed);
    pressureInput.value = String(run.pressure);
    pressureValue.textContent = `${run.pressure.toFixed(2)}×`;

    const scratch = createReplayAdapter(run.seed);
    const trace = replayInputLog(scratch, run.inputLog, run.checkpointInterval);
    loadVerdict.textContent = comparisonSummary(
      "Loaded run",
      compareChecksums(run.checksums, trace.result.checksums),
    );

    adapter = createReplayAdapter(run.seed);
    scenarioLog = run.inputLog;
    recordedLog = run.inputLog;
    runCheckpoints = trace.result.checksums;
    snapshots = trace.snapshots;
    const lastEntry = run.inputLog.entries[run.inputLog.entries.length - 1] ?? null;
    currentEntry = lastEntry === null ? null : (getTickInput(recordedLog, lastEntry.tick) ?? null);
    acc = createFixedStepAccumulator();
    acc.currentTick = lastEntry === null ? 0 : lastEntry.tick + 1;
    finished = true;
    drawScene(currentEntry);
    renderCheckpoints();
    renderStatus();
    renderEngineStatus();
  })();
});

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

async function init(): Promise<void> {
  try {
    await initRapier();
    renderGatePanel();
    restartRun();
  } catch (error) {
    runStatus.textContent = `engine failed to load: ${String(error)}`;
  }
}

void init();
