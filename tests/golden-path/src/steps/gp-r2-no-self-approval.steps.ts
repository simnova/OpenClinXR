import { When, Then } from "@cucumber/cucumber";

When("Casey saves {string} with the status approved", (_caseName: string) => "pending");
Then("the case {string} is still a draft", (_caseName: string) => "pending");
