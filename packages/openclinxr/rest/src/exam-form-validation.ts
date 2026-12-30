import type { ExamForm } from "@openclinxr/exam-assembly";
import { isRecord } from "./api-support.js";

function isStationRef(value: unknown): value is ExamForm["stationRefs"][number] {
  return isRecord(value)
    && typeof value["order"] === "number"
    && typeof value["scenarioId"] === "string"
    && typeof value["scenarioVersion"] === "number"
    && typeof value["title"] === "string";
}

export function isExamForm(value: unknown): value is ExamForm {
  return isRecord(value)
    && typeof value["examFormId"] === "string"
    && Array.isArray(value["stationRefs"])
    && value["stationRefs"].every(isStationRef);
}

export function parseApprovedForm(value: unknown): ExamForm | undefined {
  if (!isExamForm(value) || typeof value.blueprintId !== "string" || value.blueprintId.trim().length === 0) {
    return undefined;
  }
  if (value.status !== "ready_for_review" || value.coverage?.stationCount?.ok !== true) {
    return undefined;
  }
  if (!Array.isArray(value.assemblyIssues) || value.assemblyIssues.length > 0) {
    return undefined;
  }
  if (value.stationRefs.length === 0) {
    return undefined;
  }
  return value;
}
