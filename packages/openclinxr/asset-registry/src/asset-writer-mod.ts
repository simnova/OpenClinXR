import type { AssetObjectStore, AssetObjectStorePutResult } from "./object-store-mod.js";
import type { EncounterRuntimeAssetBundle } from "./runtime-bundles.js";

export type EncounterRuntimeAssetBundleWriteResult = {
  bundlePut: AssetObjectStorePutResult;
  bundleBlobName: string;
};

export async function writeEncounterRuntimeAssetBundle(input: {
  store: AssetObjectStore;
  bundle: EncounterRuntimeAssetBundle;
}): Promise<EncounterRuntimeAssetBundleWriteResult> {
  const bundleBlobName = encounterRuntimeAssetBundleBlobName(input.bundle);
  const bundlePut = await input.store.putObject({
    blobName: bundleBlobName,
    body: `${JSON.stringify(input.bundle, null, 2)}\n`,
    contentType: "application/json",
    metadata: {
      assetid: sanitizeMetadataValue(input.bundle.bundleId),
      scenarioassetid: sanitizeMetadataValue(input.bundle.scenarioId),
      reviewstatus: "approved_for_local_runtime",
      version: "frozen_encounter_bundle",
    },
  });
  return { bundlePut, bundleBlobName };
}

function encounterRuntimeAssetBundleBlobName(bundle: EncounterRuntimeAssetBundle): string {
  return [
    "tenants",
    sanitizePathSegment(bundle.tenantId),
    "sessions",
    sanitizePathSegment(bundle.examRunId),
    "encounters",
    sanitizePathSegment(bundle.encounterId),
    "asset-bundle.json",
  ].join("/");
}

function sanitizePathSegment(value: string): string {
  const sanitized = value.replace(/[^a-zA-Z0-9_.-]/g, "_");
  if (sanitized.length === 0) return "unknown";
  return sanitized;
}

function sanitizeMetadataValue(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 256);
}
