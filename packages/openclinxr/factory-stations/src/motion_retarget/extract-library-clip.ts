/**
 * CLI entry for the library clip extractor: tools spawn this file by path
 * (bind-walk-clip-all, walk-clip-census); the extraction logic lives in
 * extract-library-clip-core.ts.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { extractLibraryClip } from "@factory-stations-lib/motion-clip-extract";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flagValue = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const libraryPath = flagValue("--library");
  const clipName = flagValue("--clip");
  const outputPath = flagValue("--output");
  if (!libraryPath || !clipName || !outputPath) {
    throw new Error("extract-library-clip: --library, --clip and --output are all required.");
  }
  const report = await extractLibraryClip({ libraryPath, clipName, outputPath });
  const reportPath = flagValue("--report") ?? `${outputPath.replace(/\.glb$/u, "")}-extraction.json`;
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  process.stdout.write(`${reportPath}\n`);
}

if (process.argv[1]?.endsWith("extract-library-clip.ts")) await main();
