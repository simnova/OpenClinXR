import type {
  RuntimeProfile,
  RuntimeProviderProfileKind,
  CapabilityId,
  ProviderKind,
  ImplementationLanguage,
  CapabilityTransport,
  NetworkExposure,
  CapabilityBindingStatus,
  CapabilityPlane,
  CapabilityProviderBinding,
  CapabilityRoutingMatrix,
  RuntimeProviderPlaneReadiness,
  RuntimeProviderReadinessSurface,
  ProviderGateDomain,
  ProviderGatePath,
  ProviderGateMetadata,
} from "./types.js";
import {
  buildProviderGateMetadata,
  providerGate,
  recommendedNextActionForProviderGates,
  uniqueStrings,
  summarizeProviderPlane,
  capabilityIdsByStatus,
  planeForCapability,
  facadeForCapability,
  executableWorkerControls,
} from "./internal.js";

export function evaluateRuntimeProviderReadinessSurface(
  matrix: CapabilityRoutingMatrix,
  profile: RuntimeProfile,
): RuntimeProviderReadinessSurface {
  const profileBindings = matrix.bindings.filter((binding) => binding.profile === profile);
  const interactiveRuntimeBindings = profileBindings.filter((binding) => binding.plane === "interactive-runtime");
  const deterministicReplayReady = interactiveRuntimeBindings.length > 0
    && interactiveRuntimeBindings.every((binding) =>
      binding.status === "ready"
      && binding.providerKind === "deterministic-mock"
      && binding.networkExposure === "none"
    );
  const providerGates = buildProviderGateMetadata(profile, profileBindings, deterministicReplayReady);
  const liveInteractiveProviderReady = interactiveRuntimeBindings.length > 0
    && interactiveRuntimeBindings.every((binding) =>
      binding.status === "ready"
      && binding.providerKind !== "deterministic-mock"
      && binding.networkExposure !== "direct-public"
    )
    && providerGates
      .filter((gate) => gate.domain === "model-dialogue" || gate.domain === "speech" || gate.domain === "voice")
      .every((gate) => gate.liveProviderReady);
  const warnings = [
    deterministicReplayReady && !liveInteractiveProviderReady ? "deterministic_mock_only_not_live_provider_readiness" : undefined,
    ...providerGates
      .filter((gate) => !gate.liveProviderReady && gate.path !== "deterministic-replay")
      .map((gate) => `${profile}:${gate.gateId}:${gate.recommendedNextAction}`),
    ...interactiveRuntimeBindings
      .filter((binding) => binding.status !== "ready")
      .map((binding) => `${binding.profile}:${binding.capabilityId}:${binding.status}:${binding.providerId}`),
  ].filter((warning): warning is string => typeof warning === "string");

  return {
    profile,
    providerProfile: deterministicReplayReady ? "deterministic-replay" : profile,
    deterministicReplayReady,
    liveInteractiveProviderReady,
    interactiveRuntime: summarizeProviderPlane(profileBindings, "interactive-runtime"),
    assetPipeline: summarizeProviderPlane(profileBindings, "asset-pipeline"),
    persistence: summarizeProviderPlane(profileBindings, "persistence"),
    providerGates,
    recommendedNextAction: recommendedNextActionForProviderGates(providerGates),
    warnings,
  };
}

