import type { Page } from "playwright";

export function scenarioDetail(page: Page) {
  return {
    title: (name: string) => page.getByRole("heading", { name, exact: true }),
    summary: page.getByRole("region", { name: "The case", exact: true }),
    submission: page.getByRole("region", { name: "Submit case for review" }),
    submit: page.getByRole("button", { name: "Submit for review", exact: true }),
    confirm: page.getByRole("button", { name: "Confirm submit for review" }),
  };
}
