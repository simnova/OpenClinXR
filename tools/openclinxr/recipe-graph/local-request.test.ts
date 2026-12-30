import { describe, expect, it } from "vitest";
import { refusedLocalRequest } from "./local-request.js";

describe("refusedLocalRequest", () => {
  it.each([
    { host: "127.0.0.1:8787" },
    { host: "localhost:8787", origin: "http://localhost:5173" },
    { host: "[::1]:8787", origin: "http://127.0.0.1:5173" },
    {},
  ])("answers local tools and local pages: %j", (headers) => {
    expect(refusedLocalRequest(headers)).toBeUndefined();
  });

  it.each([
    { host: "127.0.0.1:8787", origin: "https://example.com" },
    { host: "127.0.0.1:8787", origin: "null" },
    { host: "127.0.0.1:8787", origin: "http://localhost.example.com" },
    { host: "rebound.example.com:8787" },
    { host: "127.0.0.1.example.com:8787" },
    { host: "" },
    { host: "example.com@127.0.0.1:8787" },
    { host: "127.0.0.1:8787", "sec-fetch-site": "cross-site" },
  ])("refuses another website: %j", (headers) => {
    expect(refusedLocalRequest(headers)).toMatch(/localhost only/);
  });
});
