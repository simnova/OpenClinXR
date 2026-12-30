import { useEffect, useState } from "react";
import type { CaseAuthoringApiClient } from "./case-authoring-workbench.js";

/** null holds the link during discovery. undefined keeps the standalone room. */
export function useExamRoom(load: CaseAuthoringApiClient["getExamRoom"]): string | null | undefined {
  const [address, setAddress] = useState<string | null | undefined>(null);
  useEffect(() => {
    if (!load) return;
    let active = true;
    setAddress(null);
    void load().then(
      (room) => {
        if (active) setAddress(room.enabled ? room.wsUrl : undefined);
      },
      () => {
        if (active) setAddress(undefined);
      },
    );
    return () => { active = false; };
  }, [load]);
  return load ? address : undefined;
}
