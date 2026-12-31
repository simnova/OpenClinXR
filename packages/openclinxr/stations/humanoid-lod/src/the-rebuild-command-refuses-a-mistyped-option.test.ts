import { expect, it } from "vitest";

type Options = { sourceOnly: boolean; questOnly: boolean; stems: string[] };
// The station's room scripts are plain ESM without declarations; load by URL.
const { readRebuildOptions } = (await import(new URL("../room/rebuild-options.mjs", import.meta.url).href)) as { readRebuildOptions(argv: string[]): Options };

it.each<[string[], Options]>([
  [["a", "b"], { sourceOnly: false, questOnly: false, stems: ["a", "b"] }],
  [["--", "--quest", "a"], { sourceOnly: false, questOnly: true, stems: ["a"] }],
  [["--quest-variants", "a"], { sourceOnly: false, questOnly: true, stems: ["a"] }],
  [["a", "--source-only"], { sourceOnly: true, questOnly: false, stems: ["a"] }],
])("reads %j", (argv, options) => {
  expect(readRebuildOptions(argv)).toEqual(options);
});

it.each([
  [["--sorce-only", "a"], "unknown option --sorce-only"],
  [["--quest", "--source-only", "a"], "exclude each other"],
  [["--quest"], "usage"],
])("refuses %j", (argv, message) => {
  expect(() => readRebuildOptions(argv)).toThrow(message);
});
