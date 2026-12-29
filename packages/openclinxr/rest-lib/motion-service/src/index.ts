/** Public interface of @rest-lib/motion-service, a part of @openclinxr/rest. */
export type { MotionPosture, ResolvedActorMovement } from "./motion-service-port.js";
export { createBuiltActorResolver, createBundleMonitorTargetResolver, createBundlePersonGlbResolver, createHttpMotionServicePort, createRestingPosePort, isLoopbackMotionServiceUrl, motionServiceUrlFromEnv, resolveActorMovement } from "./motion-service-port.js";
