import * as packageEntrypoint from "@openclinxr/compute-services-spec";
import type {
  BlenderDevice,
  ComputeProcessResult,
  ComputeServices,
} from "@openclinxr/compute-services-spec/contracts";
import * as contractsEntrypoint from "@openclinxr/compute-services-spec/contracts";
import { describe, expect, expectTypeOf, it } from "vitest";

describe("compute services spec entrypoints", () => {
  it("publishes an empty root and the declared type-only contracts", () => {
    expect(Object.keys(packageEntrypoint)).toEqual([]);
    expect(Object.keys(contractsEntrypoint)).toEqual([]);

    expectTypeOf<BlenderDevice>().toEqualTypeOf<"metal" | "cpu">();
    expectTypeOf<ComputeProcessResult>().toEqualTypeOf<{
      code: number;
      stdout: string;
      stderr: string;
      timedOut: boolean;
      signal: string | null;
    }>();
    expectTypeOf<keyof ComputeServices>().toEqualTypeOf<"blender" | "gpuJob" | "sceneCapture">();
    expectTypeOf<ReturnType<ComputeServices["blender"]["run"]>>().toEqualTypeOf<Promise<ComputeProcessResult>>();
    expectTypeOf<ReturnType<ComputeServices["gpuJob"]["run"]>>().toEqualTypeOf<Promise<ComputeProcessResult>>();
  });
});
