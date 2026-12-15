import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

/** Read one JSON request body without conflating malformed JSON with an absent body. */
export async function readJsonBody<T = unknown>(context: Context): Promise<T> {
  if (context.req.header("content-length") === "0") {
    return {} as T;
  }

  const text = await context.req.text();
  if (text.length === 0) {
    return {} as T;
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HTTPException(400, {
      res: context.json({ error: "malformed_json" }, 400),
    });
  }
}
