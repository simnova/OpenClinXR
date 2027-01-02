import { Question } from "@serenity-js/core";
import { expect } from "@playwright/test";
import { authoring } from "../pages/authoring.js";
import { scenarioDetail } from "../pages/scenario-detail.js";
import { caseyPage } from "../support/cast.js";

export const draftId = (name: string, submitted: boolean) =>
  Question.about(`the saved draft of ${name}`, async (actor) => {
    const page = await caseyPage(actor);
    const detail = scenarioDetail(page);
    await expect(detail.title(name)).toBeVisible();
    await expect(detail.summary).toContainText("Status: draft, version 1.");
    if (submitted) {
      await expect(detail.submission).toContainText(/Submitted for review by Casey at \d{4}-/);
    } else {
      await expect(detail.submission).not.toContainText("Submitted for review by");
      // Reopen the persisted draft through the picker, then return to its review page.
      await page.goto("/authoring/new");
      const form = authoring(page);
      await form.drafts.fill(name);
      await form.drafts.press("Enter");
      await expect(form.title).toHaveValue(name);
      await page.goBack();
      await expect(detail.title(name)).toBeVisible();
    }
    const id = /^\/scenarios\/([^/]+)$/.exec(new URL(page.url()).pathname)?.[1];
    if (!id) throw new Error("The draft did not open on its scenario detail page");
    return id;
  });
