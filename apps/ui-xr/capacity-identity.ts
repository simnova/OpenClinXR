import type { Plugin } from "vite";

export type OpenClinXrXrAppMetadata = {
  packageName: string;
  version: string;
  gitCommit: string;
  buildTime: string;
  mode: string;
  capacitySourceHash: string;
};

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
