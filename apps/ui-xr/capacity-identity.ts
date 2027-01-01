import type { Plugin } from "vite";
import type { OpenClinXrXrAppMetadata } from "./vite.config.js";

export function capacityIdentityPlugin(
  root: string,
  mode: string,
  build: (root: string) => void,
  readMetadata: (mode: string, root: string) => OpenClinXrXrAppMetadata,
) {
  let metadata: OpenClinXrXrAppMetadata;
  return {
    name: "capacity-runtime-build-identity",
    // Knip inspects the config factory before workspace packages have been built.
    config() {
      build(root);
      metadata = readMetadata(mode, root);
      return { define: { __OPENCLINXR_UI_XR_APP_METADATA__: JSON.stringify(metadata) } };
    },
    transformIndexHtml() {
      const { gitCommit, capacitySourceHash } = metadata;
      return [{
        tag: "script",
        attrs: { id: "capacity-app-metadata", type: "application/json" },
        children: JSON.stringify({ gitCommit, capacitySourceHash }).replaceAll("<", "\\u003c"),
        injectTo: "head" as const,
      }];
    },
  } satisfies Plugin;
}
