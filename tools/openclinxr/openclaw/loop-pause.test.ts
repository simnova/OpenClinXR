import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resetCoordinationRootCache } from "./coordination-root.js";
import {
  assertLoopNotPaused,
  cliSignalsStillTrue,
  LOOP_PAUSE_HISTORY,
  LoopPausedError,
  MIN_ROOT_CAUSE_LENGTH,
  pauseLoop,
  readLoopPause,
  mergeWithoutProofsStillTrue,
  resumeLoop,
  type LoopPauseRecord,
  type TripwireSignal,
} from "./loop-pause.js";

function tempCoordRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  process.env["OPENCLINXR_COORDINATION_ROOT"] = root;
  resetCoordinationRootCache();
  return root;
}


const debtRoseSignal = (refs: number, size: number): TripwireSignal => ({
  id: "debt-rose",
  detail: `debt rose refs=${refs} size=${size}`,
  observed: { brokenReferenceCeilings: refs, sizeFreezeEntries: size },
});

afterEach(() => {
  resetCoordinationRootCache();
  delete process.env["OPENCLINXR_COORDINATION_ROOT"];
});

describe("loop-pause assertLoopNotPaused", () => {
  it("passes on a clean root, throws when paused with incidentId in the message", () => {
    const coord = tempCoordRoot("loop-pause-assert-");
    try {
      expect(() => assertLoopNotPaused(coord)).not.toThrow();

      const record = pauseLoop(coord, {
        reason: "probe halt",
        signals: [debtRoseSignal(1, 2)],
        setBy: "tripwire",
      });

      expect(() => assertLoopNotPaused(coord)).toThrow(LoopPausedError);
      try {
        assertLoopNotPaused(coord);
        expect.fail("expected throw");
      } catch (err) {
        expect(err).toBeInstanceOf(LoopPausedError);
        const msg = (err as Error).message;
        expect(msg).toContain(record.incidentId);
        expect(msg).toContain("probe halt");
      }
    } finally {
      rmSync(coord, { recursive: true, force: true });
    }
  });

  it("resolves the pause file through the SHARED coordination root (not private cwd)", () => {
    // Private-lease bug class: if pause were cwd-relative, worktree A and worktree B would
    // each see a different bit and the halt would never halt.
    const coord = tempCoordRoot("loop-pause-shared-");
    const cwdA = mkdtempSync(join(tmpdir(), "loop-pause-cwd-a-"));
    const cwdB = mkdtempSync(join(tmpdir(), "loop-pause-cwd-b-"));
    try {
      const record = pauseLoop(cwdA, {
        reason: "shared-root proof",
        signals: [],
        setBy: "human",
      });

      // Different cwd, same OPENCLINXR_COORDINATION_ROOT override → same pause bit.
      expect(readLoopPause(cwdB)?.incidentId).toBe(record.incidentId);
      expect(() => assertLoopNotPaused(cwdB)).toThrow(LoopPausedError);

      // And the file physically lives under the shared coordination root, not cwdA.
      const onDisk = readFileSync(
        join(coord, ".openclinxr/openclaw/LOOP-PAUSED.json"),
        "utf8",
      );
      expect(onDisk).toContain(record.incidentId);
    } finally {
      rmSync(coord, { recursive: true, force: true });
      rmSync(cwdA, { recursive: true, force: true });
      rmSync(cwdB, { recursive: true, force: true });
    }
  });
});

describe("loop-pause resumeLoop refusals and audit", () => {
  it("refuses on a mismatched incidentId", () => {
    const coord = tempCoordRoot("loop-pause-mismatch-");
    const evidence = join(coord, "evidence.txt");
    writeFileSync(evidence, "proof\n");
    try {
      const record = pauseLoop(coord, {
        reason: "mismatch probe",
        signals: [],
        setBy: "human",
      });
      const result = resumeLoop(
        coord,
        {
          incidentId: "lp-not-the-real-one",
          rootCause: "x".repeat(MIN_ROOT_CAUSE_LENGTH),
          evidencePaths: [evidence],
          clearedBy: "test",
          acknowledgeUncheckedSignals: true,
        },
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.some((e) => e.includes("incidentId mismatch"))).toBe(true);
        expect(result.errors.some((e) => e.includes(record.incidentId))).toBe(true);
      }
      // Pause bit must remain.
      expect(readLoopPause(coord)?.incidentId).toBe(record.incidentId);
    } finally {
      rmSync(coord, { recursive: true, force: true });
    }
  });

  it("refuses on empty rootCause and on evidencePaths that do not exist", () => {
    const coord = tempCoordRoot("loop-pause-ack-fields-");
    try {
      const record = pauseLoop(coord, {
        reason: "field probe",
        signals: [],
        setBy: "human",
      });
      const result = resumeLoop(coord, {
        incidentId: record.incidentId,
        rootCause: "",
        evidencePaths: [join(coord, "does-not-exist.txt")],
        clearedBy: "test",
        acknowledgeUncheckedSignals: true,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.some((e) => e.includes("rootCause is empty"))).toBe(true);
        expect(result.errors.some((e) => e.includes("does not exist"))).toBe(true);
        // Also short rootCause alone:
      }

      const short = resumeLoop(coord, {
        incidentId: record.incidentId,
        rootCause: "too short",
        evidencePaths: [],
        clearedBy: "test",
        acknowledgeUncheckedSignals: true,
      });
      expect(short.ok).toBe(false);
      if (!short.ok) {
        expect(short.errors.some((e) => e.includes("rootCause too short"))).toBe(true);
        expect(short.errors.some((e) => e.includes("evidencePaths is empty"))).toBe(true);
      }
    } finally {
      rmSync(coord, { recursive: true, force: true });
    }
  });

  it("refuses when injected signalsStillTrue still returns the signal — and names it", () => {
    const coord = tempCoordRoot("loop-pause-signal-still-");
    const evidence = join(coord, "fix.md");
    writeFileSync(evidence, "fixed ceiling\n");
    try {
      const sig = debtRoseSignal(10, 20);
      const record = pauseLoop(coord, {
        reason: "debt rose on main",
        signals: [sig],
        setBy: "tripwire",
      });
      const result = resumeLoop(
        coord,
        {
          incidentId: record.incidentId,
          rootCause: "Raised a size freeze ceiling during probe; not yet reverted.",
          evidencePaths: [evidence],
          clearedBy: "test",
        },
        {
          signalsStillTrue: () => [sig],
        },
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.some((e) => e.includes("signal still true: debt-rose"))).toBe(
          true,
        );
      }
      expect(readLoopPause(coord)).not.toBeNull();
    } finally {
      rmSync(coord, { recursive: true, force: true });
    }
  });

  it("refuses when no signalsStillTrue callback is given and acknowledgeUncheckedSignals is not set", () => {
    const coord = tempCoordRoot("loop-pause-no-callback-");
    const evidence = join(coord, "e.txt");
    writeFileSync(evidence, "x\n");
    try {
      const record = pauseLoop(coord, {
        reason: "no-callback probe",
        signals: [debtRoseSignal(1, 1)],
        setBy: "tripwire",
      });
      const result = resumeLoop(coord, {
        incidentId: record.incidentId,
        rootCause: "Trying to resume without proving signals are clear.",
        evidencePaths: [evidence],
        clearedBy: "test",
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(
          result.errors.some((e) => e.includes("acknowledgeUncheckedSignals")),
        ).toBe(true);
      }
    } finally {
      rmSync(coord, { recursive: true, force: true });
    }
  });

  it("successful resume removes the pause and appends history; refused resume also appends", () => {
    const coord = tempCoordRoot("loop-pause-history-");
    const evidence = join(coord, "ok.txt");
    writeFileSync(evidence, "reverted ceiling\n");
    try {
      const record = pauseLoop(coord, {
        reason: "history probe",
        signals: [],
        setBy: "human",
      });

      const refused = resumeLoop(coord, {
        incidentId: "wrong-id",
        rootCause: "x".repeat(MIN_ROOT_CAUSE_LENGTH),
        evidencePaths: [evidence],
        clearedBy: "test",
        acknowledgeUncheckedSignals: true,
      });
      expect(refused.ok).toBe(false);

      const ok = resumeLoop(
        coord,
        {
          incidentId: record.incidentId,
          rootCause: "Human pause for probe; clearing after capturing refusal audit line.",
          evidencePaths: [evidence],
          clearedBy: "test-runner",
        },
        { signalsStillTrue: () => [] },
      );
      expect(ok).toEqual({ ok: true });
      expect(readLoopPause(coord)).toBeNull();
      expect(() => assertLoopNotPaused(coord)).not.toThrow();

      const historyPath = join(coord, LOOP_PAUSE_HISTORY);
      const history = readFileSync(historyPath, "utf8").trim().split("\n");
      // pause + resume-refused + resume-ok
      expect(history.length).toBeGreaterThanOrEqual(3);
      const actions = history.map((line) => (JSON.parse(line) as { action: string }).action);
      expect(actions).toContain("pause");
      expect(actions).toContain("resume-refused");
      expect(actions).toContain("resume-ok");
    } finally {
      rmSync(coord, { recursive: true, force: true });
    }
  });
});

/**
 * REGRESSION (2026-08-06). The CLI's real signal detector was never exercised: every other test
 * INJECTS `signalsStillTrue`, so a broken detector could not fail a single assertion. It was
 * broken — a lazy require blew up inside the module, the catch held the signal, and the loop
 * could not be resumed even with debt back at baseline. Fail-closed, but a deadlock whose only
 * escape was `--ack-unchecked-signals`: the flag that skips the check. A control satisfiable only
 * by bypassing it decays into a no-op by habit.
 *
 * These tests call the detector the CLI actually uses, so that class of breakage fails here first.
 */
describe("cliSignalsStillTrue — the detector the CLI really calls", () => {
  const record = (signals: TripwireSignal[]): LoopPauseRecord => ({
    schemaVersion: "openclinxr.loop-pause.v1",
    paused: true,
    incidentId: "lp-test",
    reason: "test",
    signals,
    setAt: new Date().toISOString(),
    setBy: "tripwire",
  });

  const debtSignal: TripwireSignal = {
    id: "debt-rose",
    detail: "debt rose",
    observed: { sizeFreezeEntries: 1 },
  };

  it("holds debt-rose with a no-detector note (scorecard removed)", () => {
    const root = mkdtempSync(join(tmpdir(), "loop-pause-cli-"));
    process.env["OPENCLINXR_COORDINATION_ROOT"] = root;
    resetCoordinationRootCache();
    try {
      const still = cliSignalsStillTrue(root, record([debtSignal]));
      expect(still).toHaveLength(1);
      expect(still[0]?.detail).toMatch(/no CLI detector/);
    } finally {
      delete process.env["OPENCLINXR_COORDINATION_ROOT"];
      resetCoordinationRootCache();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("holds a signal id it has no detector for, rather than assuming it is clear", () => {
    const root = mkdtempSync(join(tmpdir(), "loop-pause-cli2-"));
    process.env["OPENCLINXR_COORDINATION_ROOT"] = root;
    resetCoordinationRootCache();
    try {
      const still = cliSignalsStillTrue(
        root,
        record([{ id: "isolation-leak", detail: "leak", observed: {} }]),
      );
      expect(still).toHaveLength(1);
      expect(still[0]?.detail).toMatch(/no CLI detector/);
    } finally {
      delete process.env["OPENCLINXR_COORDINATION_ROOT"];
      resetCoordinationRootCache();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("merge-without-proofs detector — coverage is per-land, not per-existence", () => {
  /**
   * The signal exists but has no detector: every id except debt-rose falls through to
   * "no CLI detector", is forced still-true, and can only be cleared with the flag that skips
   * checking. Its inputs exist now — integration events and contract reports — so it is buildable.
   *
   * The obvious detector is vacuous. Peer review named four ways to fake it, all of which would
   * pass a naive test: clear whenever ANY event exists; let one old event clear a new unproven
   * land; treat every product commit as unproven forever; or match `event.head` against main's
   * HEAD — which is the WRONG OBJECT.
   *
   * Verified on the real land: integrate produces `--no-ff` merge 9bd9934 with parents
   * `145a6e7 d20f8ae`, and the recorded event.head is d20f8ae — the SECOND PARENT, never the merge
   * commit itself. A HEAD-equality check would never clear. `base` is the literal string "HEAD",
   * so anything keying on it is meaningless.
   *
   * Coverage therefore means: a merge commit C on main is covered iff some event E satisfies
   * E.head === C^2. Single-parent commits are ordinary human work and are NOT unproven lands —
   * same discriminator the integrate gate uses.
   */
  it("stays true for an integrate-shaped land whose second parent has no event", () => {
    expect(
      mergeWithoutProofsStillTrue({
        landsSincePause: [{ sha: "cafe1", secondParent: "beef1" }],
        events: [],
      }),
    ).toBe(true);
  });

  it("clears when an event covers that land's SECOND PARENT", () => {
    expect(
      mergeWithoutProofsStillTrue({
        landsSincePause: [{ sha: "cafe1", secondParent: "beef1" }],
        events: [{ slice: "s", head: "beef1" }],
      }),
    ).toBe(false);
  });

  it("is NOT cleared by an unrelated event — one old land does not vouch for a new one", () => {
    // The single most likely vacuous implementation: "an event exists, therefore proven".
    expect(
      mergeWithoutProofsStillTrue({
        landsSincePause: [{ sha: "cafe2", secondParent: "beef2" }],
        events: [{ slice: "older", head: "beef1" }],
      }),
    ).toBe(true);
  });

  it("ignores single-parent commits — ordinary work on main is not an unproven land", () => {
    // Otherwise every human commit pins the signal true forever and the pause becomes permanent,
    // which trains use of --ack-unchecked-signals, the flag that skips checking.
    expect(
      mergeWithoutProofsStillTrue({
        landsSincePause: [{ sha: "cafe3", secondParent: undefined }],
        events: [],
      }),
    ).toBe(false);
  });

  it("requires EVERY land since the pause to be covered, not merely the newest", () => {
    expect(
      mergeWithoutProofsStillTrue({
        landsSincePause: [
          { sha: "cafe1", secondParent: "beef1" },
          { sha: "cafe2", secondParent: "beef2" },
        ],
        events: [{ slice: "s", head: "beef2" }],
      }),
    ).toBe(true);
  });
});
