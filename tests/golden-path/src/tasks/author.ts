import { Interaction } from "@serenity-js/core";
import { expect } from "@playwright/test";
import { authoring } from "../pages/authoring.js";
import { scenarioDetail } from "../pages/scenario-detail.js";
import { caseyPage } from "../support/cast.js";
import { chestPainCase } from "../support/chest-pain-case.js";

export const startCase = (name: string) =>
  Interaction.where(`#actor starts ${name}`, async (actor) => {
    const form = authoring(await caseyPage(actor));
    await form.title.fill(name);
    await form.objective.fill(chestPainCase.objective);
    // Filter the searchable room selector down to one choice before accepting it.
    await form.room.fill(chestPainCase.room);
    await form.room.press("Enter");
    await form.next.click();
  });

export const describePatient = () =>
  Interaction.where("#actor describes the patient and history", async (actor) => {
    const form = authoring(await caseyPage(actor));
    await form.patient.fill(chestPainCase.patient);
    await form.age.fill(chestPainCase.age);
    await form.opening.fill(chestPainCase.opening);
    await form.next.click();
    await form.history.fill(chestPainCase.history);
    await form.next.click();
  });

export const saveDraft = () =>
  Interaction.where("#actor saves and opens the draft for review", async (actor) => {
    const form = authoring(await caseyPage(actor));
    await form.save.click();
    await expect(form.preview).toContainText(chestPainCase.opening);
    await form.review.click();
  });

export const submitCase = () =>
  Interaction.where("#actor confirms submission for faculty review", async (actor) => {
    const page = await caseyPage(actor);
    const detail = scenarioDetail(page);
    await detail.submit.click();
    await detail.confirm.click();
    await expect(detail.submission).toContainText("Submitted for review by Casey at");
    // Discard the local confirmation so the next step checks the stored submission.
    await page.reload();
  });
