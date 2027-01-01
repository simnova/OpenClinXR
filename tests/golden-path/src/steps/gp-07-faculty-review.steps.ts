import { Given, When, Then } from "@cucumber/cucumber";

Given("a learner has finished an exam that includes {string}", (_caseName: string) => "pending");
Given("Fran the faculty reviewer is signed in to the admin site", () => "pending");
When("Fran opens the review of that exam", () => "pending");
Then("Fran sees each station with its recorded turns", () => "pending");
Then("Fran sees which rubric items the trace covers", () => "pending");
When("Fran replays station {int}", (_station: number) => "pending");
Then("the replay shows the learner's questions and the patient's replies in order", () => "pending");
Then("the replay does not allow changes to the recording", () => "pending");
When("Fran finalizes the sign-off", () => "pending");
Then("the sign-off is recorded as finalized with the server's time", () => "pending");
