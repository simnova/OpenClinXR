import { existsSync } from "node:fs";
import path from "node:path";
import { repoRoot } from "@openclinxr/factory-station-core/runner";
import { KNOWN_EQUIPMENT_SUBJECTS, type EquipmentSubjectEntry } from "@factory-stations-lib/equipment-freeze";

export { repoRoot };

export function resolvePackPath(rel: string, root = repoRoot()): string {
  const env = process.env["OPENCLINXR_TRELLIS_PACKS"];
  if (env) return path.join(env, rel);

  const tracked = path.join(root, "tools/openclinxr/asset-pipeline/trellis/packs", rel);
  if (existsSync(tracked)) return tracked;

  const local = path.join(root, ".openclinxr/evidence/issue-232", rel);
  if (existsSync(local)) return local;

  return path.join(root, "tools/openclinxr/asset-pipeline/trellis/packs", rel);
}

export function resolveExistingViewPaths(entry: EquipmentSubjectEntry, root = repoRoot()): string[] {
  return entry.viewRels.map((rel) => resolvePackPath(rel, root)).filter((p) => existsSync(p));
}

export function findEquipmentSubject(subjectId: string): EquipmentSubjectEntry | undefined {
  return KNOWN_EQUIPMENT_SUBJECTS.find((row) => row.subjectId === subjectId);
}
