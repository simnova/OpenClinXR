import { createRouteManifest } from "@openclinxr/ui-route-shared";

export const adminWorkbenchRoutes = createRouteManifest([
  {
    id: "workbench-overview",
    path: "/",
    label: "Workbench Overview",
    description: "Review the available admin workbenches and publication gates.",
    capabilityTags: ["Ant Design 6"],
  },
  {
    id: "case-authoring",
    path: "/authoring",
    label: "Case Authoring",
    description: "Create and edit encounter cases that drive the factory; export scenario-bank JSON.",
    capabilityTags: ["Ant Design 6", "ScenarioSchema"],
  },
  {
    id: "scenario-bank",
    path: "/scenarios",
    label: "Scenario Bank",
    description: "Author, validate, and review case-bank scenarios before publication.",
    capabilityTags: ["GraphQL Codegen", "Apollo Client"],
  },
  {
    id: "scenario-detail",
    path: "/scenarios/:scenarioId",
    label: "Scenario Detail",
    description: "Inspect and govern one scenario selected from the scenario bank.",
    capabilityTags: ["GraphQL Codegen", "Apollo Client"],
  },
  {
    id: "review-packet-replay",
    path: "/reviews",
    label: "Review Replay",
    description: "Inspect trace replay, actor responses, scoring evidence, and reviewer findings.",
    capabilityTags: ["OpenTelemetry", "Serenity/JS"],
  },
  {
    id: "exam-form-workbench",
    path: "/exam-forms",
    label: "Exam Forms",
    description: "Assemble locked station sequences from approved scenarios and coverage targets.",
    capabilityTags: ["Psychometric Review", "MongoDB"],
  },
  {
    id: "exam-codes",
    path: "/exam-codes",
    label: "Exam Codes",
    description: "Make short learner sign-in codes for an exam form, see their state, and withdraw them.",
    capabilityTags: ["Exam forms"],
  },
  {
    id: "faculty-review",
    path: "/faculty-review",
    label: "Faculty Review",
    description: "Join a finished encounter room as faculty, read each station's turns and score, and finalize the review.",
    capabilityTags: ["Colyseus"],
  },
  {
    id: "recipe-graph",
    path: "/recipe",
    label: "Recipe graph",
    description: "Inspect the compiled station-step graph for a scenario, edit params, and run the factory from a node.",
    capabilityTags: ["React Flow", "RecipeGraph"],
  },
]);

export const adminPublicationGates = Object.freeze([
  "Clinical review",
  "Psychometric review",
  "Legal review",
  "Simulation QA",
]);


/** The /faculty-review route: joins a finished encounter room as faculty and finalizes the review. */
export { FacultyReviewRoute } from "./faculty-review-console.js";
export { ScenarioAuthoringPreviewPanel } from "./scenario-authoring-preview/scenario-authoring-preview-panel.js";
export { capabilityTagColor } from "@ui-route-admin-lib/review-promotion";
export { ReviewReplayWorkbenchProvider, ReviewReplayWorkbenchUI } from "./review-replay-workbench.js";
export { ScenarioBankWorkbenchProvider, ScenarioBankWorkbenchUI } from "./scenario-bank-workbench.js";
export { ScenarioDetailWorkbenchProvider, ScenarioDetailWorkbenchUI } from "./scenario-detail-workbench.js";
export { SeedBlueprintWorkbenchProvider, SeedBlueprintWorkbenchUI } from "./seed-blueprint-workbench.js";
/** The admin "/" overview: one card per workbench route, then the publication gates in review order. */
export { WorkbenchOverview } from "./workbench-overview.js";
