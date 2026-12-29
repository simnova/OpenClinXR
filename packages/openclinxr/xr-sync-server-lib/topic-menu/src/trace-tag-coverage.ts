/**
 * Structural trace-event input (the fields coverage reads). The conversation
 * group's `ConversationTraceEvent`/`ConversationTrace` satisfy this shape;
 * keeping the structural type here lets this bottom-layer module move to a
 * part below the conversation group without importing it.
 */
export interface TraceCoverageEventLike {
  kind: string;
  tag?: unknown;
  coveredTags?: unknown;
}

export interface TraceCoverageLike {
  events: readonly TraceCoverageEventLike[];
}

/** Review-safe scenario fields needed to evaluate required trace tag coverage. */
export interface TraceTagCoverageScenario {
  requiredTraceTags: string[];
  reviewRubric: Array<{ rubricId: string; requiredTraceTags: string[] }>;
}

/** One persisted rubric item's evidence split (labels deliberately excluded). */
export interface TraceTagRubricCoverage {
  rubricId: string;
  observedTags: string[];
  missingTags: string[];
}

export interface TraceTagCoverage {
  observedTraceTags: string[];
  missingRequiredTraceTags: string[];
  rubricCoverage: TraceTagRubricCoverage[];
}

/**
 * Ordered-dedup split matching domain/src/station-state.ts:113:
 * keep the first occurrence of each required tag, then partition in that order.
 */
export function splitRequiredTraceTags(required: readonly string[], produced: ReadonlySet<string>): { observed: string[]; missing: string[] } {
  const unique = [...new Set(required)];
  return {
    observed: unique.filter((tag) => produced.has(tag)),
    missing: unique.filter((tag) => !produced.has(tag)),
  };
}

/** Produced tags come only from persisted trace events, never scenario config. */
export function producedTraceTagsOfEvents(events: readonly TraceCoverageEventLike[]): Set<string> {
  const produced = new Set<string>();
  for (const event of events) {
    if (typeof event.tag === "string") {
      produced.add(event.tag);
    }
    if (Array.isArray(event.coveredTags)) {
      for (const entry of event.coveredTags) {
        if (typeof entry === "string") produced.add(entry);
      }
    }
    if (event.kind === "note-submitted") {
      produced.add("patient_note_submitted");
    }
  }
  return produced;
}

/** Produced tags come only from persisted trace events, never scenario config. */
export function producedTraceTags(trace: TraceCoverageLike): Set<string> {
  return producedTraceTagsOfEvents(trace.events);
}

/** Build station-level and per-rubric coverage from one tracer snapshot. */
export function traceTagCoverage(trace: TraceCoverageLike, scenario: TraceTagCoverageScenario): TraceTagCoverage {
  const produced = producedTraceTags(trace);
  const station = splitRequiredTraceTags(scenario.requiredTraceTags, produced);
  return {
    observedTraceTags: station.observed,
    missingRequiredTraceTags: station.missing,
    rubricCoverage: scenario.reviewRubric.map((item) => {
      const split = splitRequiredTraceTags(item.requiredTraceTags, produced);
      return { rubricId: item.rubricId, observedTags: split.observed, missingTags: split.missing };
    }),
  };
}
