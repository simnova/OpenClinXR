import { When, Then } from "@cucumber/cucumber";

When("Casey starts a new case called {string}", (_caseName: string) => "pending");
When("Casey describes a patient with chest pressure that started on the stairs", () => "pending");
When("Casey saves the case as a draft", () => "pending");
Then("the case {string} is listed as a draft", (_caseName: string) => "pending");
When("Casey submits the case for review", () => "pending");
Then("the case {string} is waiting for review", (_caseName: string) => "pending");
Then("learners cannot open {string} because it is not approved", (_caseName: string) => "pending");
