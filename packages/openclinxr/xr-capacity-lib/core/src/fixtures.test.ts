import { describe, expect, it } from "vitest";
import { makeFixtureCampaign } from "@xr-capacity-lib/core";

describe("fixture campaign (synthetic unit data only)", () => {
	it("every fixture run remains synthetic", () => {
		expect(makeFixtureCampaign().every((testCase) => testCase.run.provenance === "synthetic")).toBe(true);
	});
});
