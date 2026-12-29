/**
 * Isolated-subject lab dispatcher (lane aisha-parity, P2): every
 * bootIsolatedSubjectLab caller lands here. Parity specs (any parity-only key
 * set) boot the parity capture in ./parity-lab.js; every other spec boots the
 * restored isolated-subject-lab.js byte-for-byte (cornea pin
 * assertStrictLabSourceBinding). apps/ui-xr/isolated-subject.html imports the
 * name from @openclinxr/xr-scene and is untouched.
 *
 * The two boot targets are injectable for tests: dispatchLabBoot(spec, { lab,
 * parity }) routes the IDENTICAL spec object to exactly one target.
 */

import { dispatchLabBoot, type EntrySpec } from "@xr-scene-lib/render-parity";
import { bootIsolatedSubjectLab as bootRestoredLab } from "../isolated-subject-lab.js";
import { parseIsolatedSubjectSpec } from "../isolated-subject-spec-params.js";
import { bootParityLab, type ParityLabSpec } from "./parity-lab.js";

export { dispatchLabBoot, type EntrySpec, isParitySpec, type LabBootTarget } from "@xr-scene-lib/render-parity";
/** Boot the isolated-subject lab from the #app element and URL spec (probe-only entry). */
export function bootIsolatedSubjectLab(): void {
  const spec = parseIsolatedSubjectSpec() as unknown as EntrySpec;
  dispatchLabBoot(spec, {
    lab: () => {
      bootRestoredLab();
    },
    parity: (paritySpec) => {
      bootParityLab(paritySpec as ParityLabSpec);
    },
  });
}
