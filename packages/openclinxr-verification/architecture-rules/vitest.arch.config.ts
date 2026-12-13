import { archConfig } from "@cellix/config-vitest/arch";
import { configDefaults, defineConfig, mergeConfig } from "vitest/config";
import pause from "./carve-pause.json" with { type: "json" };

const paused = Object.keys(pause.paused);
const overdue = new Date().toISOString().slice(0, 10) > pause.reviewBy ? " REVIEW OVERDUE" : "";
console.warn(`architecture: ${paused.length} ledger suites paused, review by ${pause.reviewBy}${overdue} (carve-pause.json)`);

export default mergeConfig(archConfig, defineConfig({ test: { exclude: [...configDefaults.exclude, ...paused] } }));
