import type { Page } from "playwright";

export function authoring(page: Page) {
  return {
    drafts: page.getByRole("combobox", { name: "Open a saved draft" }),
    title: page.getByLabel("Case title", { exact: true }),
    objective: page.getByLabel("Objective", { exact: true }),
    roomFacts: page.getByLabel("Room facts", { exact: true }),
    room: page.getByRole("combobox", { name: "Room", exact: true }),
    next: page.getByRole("button", { name: "Continue", exact: true }),
    patient: page.getByLabel("Patient name", { exact: true }),
    age: page.getByLabel("Age", { exact: true }),
    opening: page.getByLabel("First sentence they say"),
    history: page.getByLabel("History", { exact: true }),
    save: page.getByRole("button", { name: "Save draft", exact: true }),
    preview: page.getByRole("region", { name: "Learner preview" }),
    review: page.getByRole("link", { name: "Send to faculty review" }),
  };
}
