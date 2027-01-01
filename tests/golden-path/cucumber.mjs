import { relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Cucumber reads paths from the folder it is started in, so these follow this file. */
const here = relative(process.cwd(), fileURLToPath(new URL(".", import.meta.url)));

export default {
  paths: [`${here}/features/**/*.feature`],
  import: [`${here}/src/support/*.ts`, `${here}/src/steps/*.ts`],
  format: ["@serenity-js/cucumber", "summary"],
  // A step that is not built yet returns "pending" and does not fail the run. An undefined step still does.
  strict: false,
};
