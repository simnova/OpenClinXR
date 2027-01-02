import { Interaction } from "@serenity-js/core";
import { expect } from "@playwright/test";
import { authoring } from "../pages/authoring.js";
import { scenarioDetail } from "../pages/scenario-detail.js";
import { caseyPage } from "../support/cast.js";

const opening = "I felt pressure in my chest as I was climbing the stairs.";

export const startCase = (name: string) =>
  Interaction.where(`#actor starts ${name}`, async (actor) => {
    const form = authoring(await caseyPage(actor));
    await form.title.fill(name);
    await form.objective.fill("Take a focused chest pain history");
    // Filter the searchable room selector down to one choice before accepting it.
    await form.room.fill("Emergency department exam bay");
    await form.room.press("Enter");
    await form.next.click();
  });

export const describePatient = () =>
  Interaction.where("#actor describes the patient and history", async (actor) => {
    const form = authoring(await caseyPage(actor));
    await form.patient.fill("Jordan Taylor");
    await form.age.fill("56");
    await form.opening.fill(opening);
    await form.next.click();
    await form.history.fill("Chest pressure started while climbing stairs.");
    await form.next.click();
  });

export const saveDraft = () =>
  Interaction.where("#actor saves and opens the draft for review", async (actor) => {
    const form = authoring(await caseyPage(actor));
    await form.save.click();
    await expect(form.preview).toContainText(opening);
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
