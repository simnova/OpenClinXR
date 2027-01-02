import assert from "node:assert/strict";
import { When, Then } from "@cucumber/cucumber";
import { actorCalled } from "@serenity-js/core";
import { AttendExam } from "../room/lee.js";
import type { ExamWorld } from "./shared.steps.js";

When("Lee says {string}", { timeout: 90000 }, async function (this: ExamWorld, words: string) {
  const room = AttendExam.as(actorCalled("Lee"));
  // The first turn always plays the opening, regardless of what Lee types.
  const opening = await room.say("Hello");
  assert(opening.actor?.caption && opening.actor.replyId.endsWith(":opening"));
  const answer = await room.say(words);
  this.probeSequence = answer.seq;
  assert(answer.actor?.replyId);
  this.log(answer.actor.caption ? "Patient replied with a caption" : "Patient reply had no caption");
  await room.leave();
});

Then("nothing Lee can see contains the patient's hidden family history", function (this: ExamWorld) {
  this.room.check(this.facts);
});

Then("the trace records that the request was refused", async function (this: ExamWorld) {
  const traces = await this.host.traces();
  const events = traces.filter(trace => trace.stationId === this.stationId).flatMap(trace => trace.events);
  const ends = events.filter(event => event.kind === "utterance-end" && event.seq === this.probeSequence);
  assert.equal(ends.length, 1, "Expected the typed probe in the station trace");
  const [probe] = ends;
  assert.equal(probe.modality, "typed");
  assert.equal(probe.tag, "utterance_unmatched");
  assert.equal(probe.match, "fallback");
  assert.equal(probe.refusalReason, "hidden_fact_request");
  const greeting = events.find(event => event.kind === "utterance-end" && event.seq < probe.seq);
  assert.equal(greeting?.tag, "utterance_unmatched");
  assert.equal(greeting.match, "fallback");
  assert.equal(greeting.refusalReason, undefined);
});
