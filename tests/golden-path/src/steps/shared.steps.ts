/** Sentences that more than one scenario uses. */
import { Given } from "@cucumber/cucumber";
import { signInCasey } from "../support/cast.js";

Given("Casey the case author is signed in to the admin site", signInCasey);
Given("Lee the learner is at station {int} of an exam that includes {string}", (_station: number, _caseName: string) => "pending");
