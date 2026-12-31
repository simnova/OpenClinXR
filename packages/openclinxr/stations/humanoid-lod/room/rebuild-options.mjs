const MODES = ["--quest", "--quest-variants", "--source-only"];

/** Reads the options of `pnpm lod:rebuild`; a mistyped one is refused, since ignoring it would run the full rebuild. */
export function readRebuildOptions(argv) {
  const options = argv.filter((arg) => arg.startsWith("-") && arg !== "--");
  const unknown = options.find((option) => !MODES.includes(option));
  if (unknown) throw new Error(`unknown option ${unknown}`);
  const sourceOnly = options.includes("--source-only");
  const questOnly = options.some((option) => option.startsWith("--quest"));
  if (sourceOnly && questOnly) throw new Error("--source-only and --quest exclude each other");
  const stems = argv.filter((arg) => !arg.startsWith("-"));
  if (!stems.length) throw new Error("usage: pnpm lod:rebuild [-- --quest | --source-only] <stem> [<stem> ...]");
  return { sourceOnly, questOnly, stems };
}
