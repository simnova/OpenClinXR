/** Parse the process port without allowing coercion, fractions, or invalid TCP ports. */
export function parsePort(value: string | undefined = process.env["PORT"]): number {
  const raw = value ?? "3000";
  if (!/^[0-9]+$/.test(raw)) {
    throw new Error(`PORT must be an integer from 1 to 65535; received ${JSON.stringify(raw)}`);
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`PORT must be an integer from 1 to 65535; received ${JSON.stringify(raw)}`);
  }
  return port;
}
