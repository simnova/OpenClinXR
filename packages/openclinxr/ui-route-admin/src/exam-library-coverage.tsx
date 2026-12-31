import type { ExamStationRunQueue } from "@ui-route-admin-lib/review-promotion";

const dimensions = [
  ["clinicalSettings", "Settings"],
  ["actorRoles", "People"],
  ["safetyCriticalTraceTags", "Safety items"],
] as const;

export function ExamLibraryCoverage({ coverage }: { coverage: ExamStationRunQueue["coverage"] }) {
  if (!coverage) return null;
  const { picked, library } = coverage;
  const gaps = dimensions.flatMap(([key, label]) => {
    const missing = library[key].filter((id) => !picked[key].includes(id));
    if (!missing.length) return [];
    const names = missing.map((id) => id.replaceAll("_", " ")).join(", ");
    return [<p key={key}>{label} in the library but not in this exam: {names}.</p>];
  });

  return (
    <section aria-label="Case library coverage">
      <p>{`This exam uses ${picked.stationCount} of ${library.candidateCount} cases.`}</p>
      {gaps.length ? gaps : <p>This exam covers every setting, person and safety item in the library.</p>}
    </section>
  );
}
