import type { ActorCommunicationProfileContext } from "@model-gateway-lib/model-adapters";

export function cloneActorCommunicationProfile(profile: ActorCommunicationProfileContext): ActorCommunicationProfileContext {
  return {
    styleFamily: profile.styleFamily,
    style: profile.style,
    intensity: profile.intensity,
    baselineMood: [...profile.baselineMood],
    communicativeness: profile.communicativeness,
    topicsToAvoid: [...profile.topicsToAvoid],
    adverseResponse: profile.adverseResponse,
    deescalationTriggers: [...profile.deescalationTriggers],
    escalationTriggers: [...profile.escalationTriggers],
    culturalLanguageNotes: [...profile.culturalLanguageNotes],
  };
}
