import { When, Then } from "@cucumber/cucumber";
import { actorCalled } from "@serenity-js/core";
import { expect } from "@playwright/test";
import { describePatient, saveDraft, startCase, submitCase } from "../tasks/author.js";
import { draftId } from "../questions/author.js";
import { learnerAccess } from "../questions/learner.js";

When("Casey starts a new case called {string}", (name: string) => actorCalled("Casey").attemptsTo(startCase(name)));
When("Casey describes a patient with chest pressure that started on the stairs", () =>
  actorCalled("Casey").attemptsTo(describePatient()));
When("Casey saves the case as a draft", () => actorCalled("Casey").attemptsTo(saveDraft()));
Then("the case {string} is listed as a draft", async (name: string) => {
  await actorCalled("Casey").answer(draftId(name, false));
});
When("Casey submits the case for review", () => actorCalled("Casey").attemptsTo(submitCase()));
Then("the case {string} is waiting for review", async (name: string) => {
  await actorCalled("Casey").answer(draftId(name, true));
});
Then("learners cannot open {string} because it is not approved", async (name: string) => {
  const id = await actorCalled("Casey").answer(draftId(name, true));
  expect(await actorCalled("Lee").answer(learnerAccess(id))).toEqual({
    learnerAddress: { status: 404, body: { error: "authored_scenario_not_approved", reason: "not_approved" } },
    adminAddress: { status: 403, body: { error: "forbidden", reason: "faculty_role_required" } },
  });
});
