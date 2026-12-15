import { describe, expect, it } from "vitest";
import { ApiApplication } from "../api-application.js";
import { registerReviewRoutes } from "./review-routes.js";

function compose() {
  return ApiApplication.create()
    .withContext(undefined, {})
    .withCoreMiddleware()
    .withRoutes((app, ctx) => {
      registerReviewRoutes(app, ctx);
    })
    .build();
}

describe("faculty score draft input validation", () => {
  it("POST without reviewerId is 400 review_input_invalid, not a 500", async () => {
    const composed = compose();
    const res = await composed.app.request("/sessions/run_missing_reviewer/faculty-score-draft", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ comments: "faculty draft without identity" }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe("review_input_invalid");
  });
});
