import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createOpenClinXrApiProxy, openClinXrAdminBuildOutput, openClinXrApiProxy } from "./vite.config.js";

describe("ui-admin Vite local API proxy", () => {
  it("proxies control-plane and XR runtime routes to the local API server", () => {
    expect(openClinXrApiProxy).toMatchObject({
      "/exam-room": { target: "http://localhost:3000", changeOrigin: true },
      "/exam-blueprints": { target: "http://localhost:3000", changeOrigin: true },
      "/exam-runs": { target: "http://localhost:3000", changeOrigin: true },
      "/runtime": { target: "http://localhost:3000", changeOrigin: true },
      "/scenario-bank": { target: "http://localhost:3000", changeOrigin: true },
      "/sessions": { target: "http://localhost:3000", changeOrigin: true },
      "/voice": { target: "http://localhost:3000", changeOrigin: true },
    });
    expect(openClinXrApiProxy).not.toHaveProperty("/scenarios");
    expect(openClinXrApiProxy).toHaveProperty(["/exam-forms/rehearsal"]);
    expect(openClinXrApiProxy, "the exam forms page itself").not.toHaveProperty(["/exam-forms"]);
  });

  it("proxies authored-scenario persistence via the /admin prefix, never /scenarios", () => {
    const proxy = createOpenClinXrApiProxy("http://127.0.0.1:3001");
    // No dedicated entry: the "/admin" prefix already matches the whole
    // authored-scenarios subtree, forwarded as-is (no rewrite).
    expect(proxy).not.toHaveProperty("/admin/authored-scenarios");
    expect(proxy["/admin"]).toMatchObject({ target: "http://127.0.0.1:3001", changeOrigin: true });
    expect(proxy["/admin"]).not.toHaveProperty("rewrite");
    expect(openClinXrApiProxy["/admin"]).toMatchObject({ target: "http://localhost:3000", changeOrigin: true });

    // Vite proxy matching is by key prefix: a request matches when its path
    // equals a key or sits under `key/`. State the two paths that matter.
    const matchesProxy = (requestPath: string) =>
      Object.keys(proxy).some((key) => requestPath === key || requestPath.startsWith(`${key}/`));
    expect(matchesProxy("/admin/authored-scenarios")).toBe(true);
    expect(matchesProxy("/admin/authored-scenarios/some_case_v1")).toBe(true);
    // /scenarios is deliberately never proxied, so SPA deep links to
    // /scenarios and /scenarios/:id keep serving the admin app.
    expect(proxy).not.toHaveProperty("/scenarios");
    expect(matchesProxy("/scenarios")).toBe(false);
    expect(matchesProxy("/scenarios/ed_chest_pain_priority_v1")).toBe(false);
  });

  it("proxies recipe-graph still/file endpoints to the recipe server", () => {
    expect(openClinXrApiProxy).toMatchObject({
      "/api/recipe": { target: "http://127.0.0.1:8787", changeOrigin: true },
    });
  });

  it("allows local browser smoke runs to point the dev proxy at a non-default API port", () => {
    expect(createOpenClinXrApiProxy("http://127.0.0.1:3001")).toMatchObject({
      "/admin": { target: "http://127.0.0.1:3001", changeOrigin: true },
      "/runtime": { target: "http://127.0.0.1:3001", changeOrigin: true },
      "/scenario-bank": { target: "http://127.0.0.1:3001", changeOrigin: true },
      "/voice": { target: "http://127.0.0.1:3001", changeOrigin: true },
    });
  });

  it("enables Rolldown code splitting for the Apollo and AntD admin bundle", () => {
    expect(openClinXrAdminBuildOutput.codeSplitting).toMatchObject({
      groups: [
        { name: "react-vendor", priority: 30 },
        { name: "antd-vendor", priority: 25 },
        { name: "xyflow-vendor", priority: 22 },
        { name: "three-vendor", priority: 24 },
        { name: "graphql-vendor", priority: 20 },
        { name: "vendor", priority: 10 },
      ],
    });
  });

  it("keeps the Portless dev script collision-safe (dynamic PORT:-0, no strictPort hard-fail)", () => {
    // Read the package.json next to this test, not process.cwd(): the root
    // spine runner starts at the repo root, package runners in apps/ui-admin.
    const packageJson = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    // PORT unset → 0 (ephemeral); strictPort=false so parallel worktrees never EADDRINUSE-crash.
    // Evidence jobs must parse Vite's Local: line (see tools/openclinxr/evidence/lib/portless-server.ts).
    const portParameter = "$" + "{PORT:-0}";

    expect(packageJson.scripts?.["dev:portless"]).toBe(
      `vite --host 127.0.0.1 --port ${portParameter} --strictPort=false`,
    );
  });
});
