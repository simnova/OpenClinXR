// Blender invocation helpers for the face-realism stages: the fail-closed
// stage-4 argv builder and the captured-output exception/log-tail readers
// shared by the bake and albedo-embed subprocesses.

/**
 * Narrow argv-builder for the stage-4 Blender bake (test seam).
 * Fail-closed: --python-exit-code 1 turns a materializer traceback
 * into a nonzero Blender exit instead of a silent zero-exit bake.
 */
export function buildStage4BlenderArgv(materialize: string, bakeArgv: string[]): string[] {
  return ["--background", "--python-exit-code", "1", "--python", materialize, "--", ...bakeArgv];
}

function blenderOutputText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Buffer) return value.toString("utf8");
  if (value instanceof Uint8Array) return Buffer.from(value).toString("utf8");
  return "";
}

/**
 * Exception message for a failed Blender bake: the last traceback line
 * from captured stdout/stderr, falling back to the exec error message.
 */
export function blenderExceptionLine(error: unknown): string {
  const err = error as { stdout?: unknown; stderr?: unknown; message?: unknown } | null;
  const outputChunks: string[] = [];
  if (err?.stdout !== undefined) {
    const text = blenderOutputText(err.stdout);
    if (text.length > 0) outputChunks.push(text);
  }
  if (err?.stderr !== undefined) {
    const text = blenderOutputText(err.stderr);
    if (text.length > 0) outputChunks.push(text);
  }
  const outputLines = outputChunks
    .join("\n")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const pythonException = outputLines.findLast((line) =>
    /^(?:[A-Za-z_][\w.]*(?:Error|Exception|Exit|Interrupt))(?::|$)/.test(line),
  );
  if (pythonException !== undefined) return pythonException.slice(0, 300);
  const lastOutputLine = outputLines.at(-1);
  if (lastOutputLine !== undefined) return lastOutputLine.slice(0, 300);
  if (err?.message !== undefined) return String(err.message).slice(-300);
  if (error !== null && error !== undefined) return String(error).slice(-300);
  return "blender bake failed with no output";
}

export function blenderFailureLogTail(error: unknown): string {
  const err = error as { stdout?: unknown; stderr?: unknown; message?: unknown } | null;
  const chunks: string[] = [];
  if (err?.stdout !== undefined) {
    const text = blenderOutputText(err.stdout);
    if (text.length > 0) chunks.push(text);
  }
  if (err?.stderr !== undefined) {
    const text = blenderOutputText(err.stderr);
    if (text.length > 0) chunks.push(text);
  }
  if (err?.message !== undefined) chunks.push(String(err.message));
  else if (error !== null && error !== undefined) chunks.push(String(error));
  return chunks.join("\n").slice(-200_000);
}
