import { Given, When, Then } from "@cucumber/cucumber";

Given("station {int} is in the encounter phase", (_station: number) => "pending");
When("Lee asks the patient {string}", (_words: string) => "pending");
Then("the patient's turn is recorded as completed", () => "pending");
Then("the trace records that Lee asked about the history of the complaint", () => "pending");
When("Lee asks the nurse {string}", (_words: string) => "pending");
Then("the trace records an ECG request", () => "pending");
