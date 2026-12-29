/**
 * Assembled-exam claim boundaries and evidence-packet digest: the not-evidence
 * lists every assembled-exam artifact carries, and the SHA-256 packet digest
 * stale-digest checks use. Split from runtime-durable-store.ts.
 */
import { createHash } from "node:crypto";
import type { AssembledExamReviewPacket } from "@openclinxr/review-workflow";

export const assembledExamRunClaimBoundary = "assembled_exam_run_not_exam_equivalence" as const;

export const assembledExamRunNotEvidenceFor = [
  "exam_equivalence",
  "clinical_validity",
  "scoring_validity",
  "quest_readiness",
  "learner_readiness",
  "production_deployment",
] as const;

export const assembledExamDispositionClaimBoundary =
  "assembled_exam_faculty_disposition_not_score_use" as const;

export const assembledExamDispositionNotEvidenceFor = [
  "exam_equivalence",
  "clinical_validity",
  "scoring_validity",
  "automated_scoring",
  "credentialing",
  "production_deployment",
] as const;

export const ASSEMBLED_EXAM_DISPOSITION_VALUES = [
  "hold",
  "needs_revision",
  "local_debrief_ready",
] as const;

/** SHA-256 hex of the stored assembled evidence packet. Stale-digest checks use this. */
export function assembledExamPacketDigest(packet: AssembledExamReviewPacket): string {
  return createHash("sha256").update(JSON.stringify(packet)).digest("hex");
}
