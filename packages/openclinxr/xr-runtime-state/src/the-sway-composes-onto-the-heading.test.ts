import { describe, expect, it } from "vitest";
import { applyStationIdleSway } from "@openclinxr/xr-runtime-state/composed-body-direction";

const person = (userData: Record<string, unknown> = {}, children: unknown[] = []) => ({ rotation: { y: 0.4 }, userData, children });

describe("staged people keep the heading they were placed with", () => {
  it("(1) both face their placed heading, or straight ahead without one", () => {
    const [patient, nurse] = [person(), person({ openClinXrBaseHeadingRadians: Math.PI })];
    applyStationIdleSway({ patient, nurse });
    expect([patient.rotation.y, nurse.rotation.y]).toEqual([0, Math.PI]);
  });

  it("(2) a supine patient and a nurse under a walking order are left alone", () => {
    const onChild = person({}, [{ userData: { openClinXrActorPosture: "supine" } }]);
    for (const patient of [person({ openClinXrActorPosture: "supine" }), onChild]) {
      const nurse = person({ openClinXrLocomotionOrderActive: true, openClinXrBaseHeadingRadians: 2 });
      applyStationIdleSway({ patient, nurse });
      expect([patient.rotation.y, nurse.rotation.y]).toEqual([0.4, 0.4]);
    }
  });
});
