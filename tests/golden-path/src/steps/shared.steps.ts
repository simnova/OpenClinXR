import { After, Given, type IWorld } from "@cucumber/cucumber";
import { actorCalled } from "@serenity-js/core";
import { AttendExam } from "../room/lee.js";
import { saveExam, verifyStored } from "../room/exam.js";
import { signInCasey } from "../support/cast.js";
import { launchExam } from "../support/launcher.js";

export interface ExamWorld extends IWorld {
  host: ReturnType<typeof launchExam>;
  facts: string[];
  room: AttendExam;
  stationId: string;
  probeSequence: number;
}

Given("Casey the case author is signed in to the admin site", signInCasey);
Given("Lee the learner is at station {int} of an exam that includes {string}", { timeout: 100_000 },
  async function (this: ExamWorld, station: number, name: string) {
    this.host = launchExam();
    const saved = await saveExam(await this.host.start(), name);
    const origin = await this.host.start(saved.form.examFormId);
    this.facts = await verifyStored(origin, saved);
    this.room = new AttendExam();
    actorCalled("Lee").whoCan(this.room);
    this.stationId = await this.room.join(origin, station, saved.scenario.scenarioId, name);
    this.log("Runtime: API-hosted xr-sync-server at /exam-room via @openclinxr/xr-sync-client");
  });

After(async function (this: ExamWorld) {
  try {
    await this.room?.leave();
  } finally {
    await this.host?.close();
  }
});
