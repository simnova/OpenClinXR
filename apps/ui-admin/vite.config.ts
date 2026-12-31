import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const localApiTarget = "http://localhost:3000";

export function createOpenClinXrApiProxy(apiTarget = process.env['OPENCLINXR_API_PROXY_TARGET'] ?? localApiTarget) {
  const recipeApiTarget = `http://127.0.0.1:${process.env['RECIPE_PORT'] ?? "8787"}`;
  return Object.freeze({
    "/exam-room": localApiProxyTarget(apiTarget),
    "/health": localApiProxyTarget(apiTarget),
    "/providers": localApiProxyTarget(apiTarget),
    "/runtime": localApiProxyTarget(apiTarget),
    "/voice": localApiProxyTarget(apiTarget),
    "/admin": localApiProxyTarget(apiTarget),
    "/scenario-bank": localApiProxyTarget(apiTarget),
    // Authored-scenario persistence (/admin/authored-scenarios) is already
    // covered by the "/admin" prefix above; /scenarios stays an SPA page
    // route, so it is deliberately never proxied.
    "/exam-blueprints": localApiProxyTarget(apiTarget),
    // Only this API address: /exam-forms itself is a page of this app.
    "/exam-forms/rehearsal": localApiProxyTarget(apiTarget),
    "/exam-runs": localApiProxyTarget(apiTarget),
    "/sessions": localApiProxyTarget(apiTarget),
    "/api/recipe": localApiProxyTarget(recipeApiTarget),
  });
}

export const openClinXrApiProxy = createOpenClinXrApiProxy();

export const openClinXrAdminBuildOutput = Object.freeze({
  codeSplitting: {
    groups: [
      {
        name: "react-vendor",
        test: /node_modules[\\/](?:\.pnpm[\\/])?(?:react|react-dom|react-router|scheduler)/,
        priority: 30,
      },
      {
        name: "antd-vendor",
        test: /node_modules[\\/](?:\.pnpm[\\/])?(?:antd|@ant-design|rc-)/,
        priority: 25,
      },
      {
        // Loaded lazily with the CompileGraphCanvas chunk; never eager.
        name: "xyflow-vendor",
        test: /node_modules[\\/](?:\.pnpm[\\/])?(?:@xyflow|classcat|d3-color|d3-dispatch|d3-drag|d3-ease|d3-interpolate|d3-selection|d3-timer|d3-transition|d3-zoom|zustand)/,
        priority: 22,
      },
      {
        // three.js for the recipe-graph GLB viewer: loaded only with the lazy canvas chunk.
        name: "three-vendor",
        test: /node_modules[\\/](?:\.pnpm[\\/])?three[@\\/]/,
        priority: 24,
      },
      {
        name: "graphql-vendor",
        test: /node_modules[\\/](?:\.pnpm[\\/])?(?:@apollo|graphql|rxjs|@graphql-typed-document-node)/,
        priority: 20,
      },
      {
        name: "vendor",
        test: /node_modules/,
        priority: 10,
      },
    ],
  },
});

export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: openClinXrAdminBuildOutput,
    },
  },
  server: {
    proxy: openClinXrApiProxy,
  },
  test: {
    environment: "jsdom",
  },
});

function localApiProxyTarget(apiTarget: string) {
  return {
    target: apiTarget,
    changeOrigin: true,
  };
}
