import { describe, expect, it } from "vitest";
import { runFixtureCampaign } from "@xr-capacity-lib/core";

describe("fixture campaign (synthetic unit data only)", () => {
	it("every fixture run remains synthetic", () => {
		expect(runFixtureCampaign().ok).toBe(true);
	});
});
