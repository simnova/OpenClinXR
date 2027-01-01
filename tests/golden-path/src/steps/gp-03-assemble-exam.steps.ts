import { Given, When, Then } from "@cucumber/cucumber";

Given("an approved case {string} exists", (_caseName: string) => "pending");
Given("Morgan the exam coordinator is signed in to the admin site", () => "pending");
When("Morgan assembles a timed exam of {int} stations that includes {string}", (_count: number, _caseName: string) => "pending");
Then("the exam lists {int} stations with their time limits", (_count: number) => "pending");
Then("one station uses the approved version of {string}", (_caseName: string) => "pending");
