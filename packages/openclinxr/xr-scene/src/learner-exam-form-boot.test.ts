import { describe, expect, it } from "vitest";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { bootLearnerExamFormFromApi } from "@openclinxr/xr-scene";
import { createLearnerCanonicalPhaseTraceStore } from "@openclinxr/xr-runtime-state";

/**
 * PLANTED CONTRACT (#57) — the fallback label must reach something a human looks at.
 *
 * THE SINGLE `it.fails` IN THIS FILE FLIPS. This header is THE RECORD, not scratch — flip it,
 * append a `## FIXED (#57)` block below, and leave the measurement intact.
 *
 * WHY A NEW FILE. `apps/ui-xr/src/main.ts` is 10232 lines against a 10240 ceiling
 * (`file-size-budgets.ts:43`) — EIGHT lines of headroom, on the file that budget itself calls the
 * "#1 paydown". The ceiling is a shrink-only ratchet and raising it is the one move that is never
 * available. So the exam-form boot path has to come OUT of main.ts, which is the point: this slice
 * moves ratchet debt as a side effect of product work rather than as a separate substrate errand.
 * main.ts also touches the DOM at import (`requireElement`, :539), so it is not directly testable.
 *
 * WHAT IS BROKEN TODAY, measured: `bootLearnerExamFormFromApi` (`main.ts:2066-2072`) wraps the whole
 * resolve in a bare catch whose only body is a comment saying to keep the fixture form (spelled out
 * rather than quoted: a star followed by a slash inside a block comment CLOSES IT, which is exactly
 * how this file failed to parse on its first run), and the evidence global it feeds
 * (`main.ts:2100-2128`) hardcodes `source: "exam_assembly_form_run"` with no notion of a fallback.
 * The on-page exam UI — `#exam-flow-station`, `#exam-flow-timer` (`main.ts:1856-1861`) — shows
 * station, phase and timer, and says NOTHING about where the cases came from.
 *
 * A FIELD IN A JSON GLOBAL IS NOT DONE. Three slices in this project landed correct and inert
 * because the wiring was described as optional. Setting `fallbackActive` on
 * `window.__openClinXrExamFormRunEvidence` and stopping would be the fourth: nothing renders it, so
 * a proctor watching a headset still cannot tell an authored exam from fixtures.
 *
 * THE CONTRACT PULLS BOTH WAYS. It requires a label to be written on the degraded path AND requires
 * the healthy path to leave the sink alone — so "always write something" fails as surely as "write
 * nothing". The label must also be readable prose, not an enum echoed at a human.
 *
 * NO DOM IS ASSERTED HERE, DELIBERATELY, and this is the residual you should know about: ui-xr has
 * no jsdom (it is a dev dependency of ui-admin only, `apps/ui-admin/package.json:40`). Adding one is
 * an unlocked decision — take it if you want a real DOM assertion and say why. This contract instead
 * injects a text sink, which proves the boot path REACHES a UI element rather than only a global.
 * That main passes the REAL element is not proven by this test; it is covered by `changed:main.ts`
 * and by a human looking at the running app.
 *
 * SIGNATURE IS THE IMPLEMENTER'S CHOICE. This reads `applyExamFormBootPresentation({ result, sink })`
 * where `sink` is anything carrying a writable `textContent`. Change the call sites and say why if a
 * different shape is better. What must not change: the degraded path puts human-readable text where
 * a person will see it, and the healthy path does not.
 *
 * SCOPE: the learner-facing surface. Whether a REVIEWER can see it afterwards is the ui-admin
 * contract in `App.test.tsx`, and the resolution semantics are in `learner-exam-scenario-source.test.ts`.
 * All three are required by #57; this file alone does not close it.
 */

type Sink = { textContent: string | null };

/** Routed fetch: durable exam-run lookup misses (404); the queue is unreachable or healthy. */
function bootFetch(queue: "unreachable" | "ok"): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/exam-runs/")) {
      return { ok: false, status: 404, json: async () => ({}) } as Response;
    }
    if (url.includes("/station-run-queue")) {
      if (queue === "unreachable") throw new Error("station_run_queue_unreachable");
      return {
        ok: true,
        status: 200,
        json: async () => ({ stationQueue: [{ scenarioId: "ed_chest_pain_priority_v1" }] }),
      } as Response;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ scenarioId: "ed_chest_pain_priority_v1", status: "approved" }),
    } as Response;
  }) as unknown as typeof fetch;
}

// The presentation applier is reached through the published boot function,
// which calls it with the resolution result and the injected sink; same
// degraded/healthy sink expectations as before.
describe("the learner can see that an exam is running on fixtures (#57)", () => {
  it("boot surfaces the fallback to the on-page exam UI, not only to the evidence global", async () => {
    expect(bootLearnerExamFormFromApi).toBeTypeOf("function");

    const degradedSink: Sink = { textContent: "" };
    await bootLearnerExamFormFromApi({
      baseUrl: "http://localhost:8787",
      examRunId: "run_fixture_fallback_test",
      examScenarioId: "ed_chest_pain_priority_v1",
      getState: () => null,
      setState: () => {},
      updateEvidence: () => {},
      presentationSink: degradedSink,
      fetch: bootFetch("unreachable"),
    });

    const shown = String(degradedSink.textContent ?? "");
    expect(shown.length, "the degraded path must write something a person can read").toBeGreaterThan(0);
    // Prose, not an enum echoed at a human: the raw snake_case token alone does not count.
    expect(shown.toLowerCase()).toContain("fixture");
    expect(shown, "a bare enum is not a message").not.toBe("fixture_fallback");

    // And the healthy path must leave it alone, or "always write a banner" satisfies the above.
    const healthySink: Sink = { textContent: "" };
    await bootLearnerExamFormFromApi({
      baseUrl: "http://localhost:8787",
      examRunId: "run_fixture_fallback_test",
      examScenarioId: "ed_chest_pain_priority_v1",
      getState: () => null,
      setState: () => {},
      updateEvidence: () => {},
      presentationSink: healthySink,
      fetch: bootFetch("ok"),
    });
    expect(String(healthySink.textContent ?? "")).toHaveLength(0);
  });
});

describe("an assigned exam is tracked on the server", () => {
  function boot(examRunId: string, postStatus: number) {
    const posted: string[] = [];
    const sink: Sink = { textContent: "" };
    const resumed: number[] = [];
    let store = createLearnerCanonicalPhaseTraceStore({
      examRunId, stationRunId: "page", scenarioId: "ed_chest_pain_priority_v1", stationOrder: 1,
    });
    const done = bootLearnerExamFormFromApi({
      baseUrl: "http://localhost:8787",
      examRunId,
      examScenarioId: "ed_chest_pain_priority_v1",
      getState: () => null,
      setState: () => {},
      updateEvidence: () => {},
      presentationSink: sink,
      phaseTrace: { getStore: () => store, setStore: (next) => { store = next; }, presentationSink: { textContent: "" } },
      tracking: {
        learnerId: "learner_1",
        stationSeconds: { encounter: 900, note: 600 },
        getElapsedSecond: () => 0,
        readStoredPhaseTrace: () => null,
        onResume: ({ elapsedSecond }) => resumed.push(elapsedSecond),
      },
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "POST") {
          posted.push(new URL(String(input)).pathname);
          return new Response("{}", { status: postStatus });
        }
        return String(input).includes("/station-run-queue") || String(input).includes("/exam-runs/")
          ? bootFetch("ok")(input)
          : new Response(JSON.stringify({ ...edChestPainScenario, status: "approved" }));
      }) as typeof fetch,
    });
    return { posted, sink, resumed, done };
  }

  it("opens the record, and says so when the server refuses it while the exam goes on", async () => {
    const page = boot("exam_assigned_1", 403);
    await expect(page.done).resolves.toBeNull();
    expect(page.posted).toEqual(["/exam-runs"]);
    expect(page.sink.textContent).toMatch(/Exam time is not being saved.*403/);
    expect(page.resumed).toEqual([]);
  });

  it("leaves a practice visit untracked", async () => {
    const page = boot("local_mabc123", 403);
    await expect(page.done).resolves.toBeNull();
    expect(page.posted).toEqual([]);
    expect(page.sink.textContent).toBe("");
  });
});

/*
 * ## FIXED (#57)
 *
 * applyExamFormBootPresentation writes prose into a textContent sink on fixture_fallback only.
 * main.ts wires #exam-flow-case-source (Case source row) as the real sink; healthy path leaves it blank.
 * Boot path extracted to learner-exam-form-boot.ts so main.ts stays under the shrink-only budget.
 * Shape-drift catch no longer swallows: applyExamFormBootRefusePresentation + clear form state.
 */
