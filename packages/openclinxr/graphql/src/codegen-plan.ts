type GraphqlCodegenPlan = {
  tool: "graphql-code-generator";
  configPath: string;
  schema: string;
  documents: string[];
  generates: Record<string, {
    preset?: string;
    plugins?: string[];
    config?: Record<string, unknown>;
  }>;
  guardrails: string[];
};

export function createGraphqlCodegenPlan(): GraphqlCodegenPlan {
  return {
    tool: "graphql-code-generator",
    configPath: "packages/openclinxr/graphql/codegen.ts",
    schema: "packages/openclinxr/graphql/src/schema.graphql",
    documents: ["packages/openclinxr/graphql/src/documents/**/*.graphql"],
    generates: {
      "packages/openclinxr/graphql/src/generated/client/": {
        preset: "client",
        config: {
          emitLegacyCommonJSImports: false,
          useTypeImports: true,
        },
      },
      "packages/openclinxr/graphql/src/generated/resolvers.generated.ts": {
        plugins: ["typescript", "typescript-resolvers"],
        config: {
          emitLegacyCommonJSImports: false,
          useTypeImports: true,
        },
      },
    },
    guardrails: [
      "Generate typed documents from local schema and operation files only.",
      "Do not generate Apollo-version-specific React hooks until Apollo Client compatibility is verified.",
    ],
  };
}
