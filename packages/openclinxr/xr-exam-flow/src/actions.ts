import {
  tickExamFormRunClock,
  type ExamFormRunState,
} from "@openclinxr/xr-runtime-state";
import { createLearnerExamFormRunState, scenariosFromFixtureSequence } from "@openclinxr/xr-scene";

export function createFormRunState(args: {
  examRunId: string;
  scenarioId: string;
  normalizedSequence: readonly string[];
}): ExamFormRunState | null {
  return createLearnerExamFormRunState(
    args.examRunId,
    scenariosFromFixtureSequence(args.normalizedSequence),
    args.scenarioId,
  );
}

export function advanceFormRunClock(
  formRunState: ExamFormRunState | null,
  formElapsedSecond: number,
): ExamFormRunState | null {
  if (!formRunState) return null;
  return tickExamFormRunClock(formRunState, formElapsedSecond);
}

