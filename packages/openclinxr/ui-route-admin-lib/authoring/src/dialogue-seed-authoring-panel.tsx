import { dialogueLockProblems, type DialogueLockLine } from "@openclinxr/shared-schemas";
import { Alert, Button, Card, Input, InputNumber, Select, Space, Tag, Typography } from "antd";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import {
  ACTOR_TURN_PLAN_CLAIM_SCOPE,
  previewAuthoredDialogueCatalog,
  validateAuthoredDialoguePreviewResponse,
  type AuthoredDialogueSeedDraft,
  type DialogueSeedActor,
  type DialogueSeedAuthoringPreviewResult,
  type DialogueSeedCatalogPreviewFn,
  type DialogueSeedDisclosurePolicy,
  type DialogueSeedFailure,
  type DialogueSeedPublicationGate,
  type FrozenActorTurnPlanPreview,
  actorToCatalogPayload,
  seedToCatalogPayload,
  uniqueStrings,
  type DialogueSeedAuthoringPreviewFailure,
  type DialogueSeedAuthoringPreviewRequest,
} from "@ui-route-admin-lib/dialogue-preview";

export type DialogueSeedAuthoringPanelProps = {
  scenarioId: string;
  scenarioVersion: number;
  actors: readonly DialogueSeedActor[];
  disclosurePolicy?: DialogueSeedDisclosurePolicy;
  initialSeeds?: readonly AuthoredDialogueSeedDraft[];
  claimLiveProvider?: boolean;
  providerId?: string;
  previewCatalog?: DialogueSeedCatalogPreviewFn;
  /** Tags this case's own lines produce; the only choices for "Locked until". */
  lockableActions?: readonly string[];
};

const EMPTY_GATE: DialogueSeedPublicationGate = {
  canPublish: false,
  liveProviderEnabled: false,
  failures: [],
  previews: [],
};

export function DialogueSeedAuthoringPanel({
  scenarioId,
  scenarioVersion,
  actors,
  disclosurePolicy,
  initialSeeds = [],
  claimLiveProvider = false,
  providerId,
  previewCatalog = previewAuthoredDialogueCatalog,
  lockableActions,
}: DialogueSeedAuthoringPanelProps): ReactElement {
  const [seeds, setSeeds] = useState<AuthoredDialogueSeedDraft[]>(() => initialSeeds.map(cloneSeed));
  const [gate, setGate] = useState<DialogueSeedPublicationGate>(EMPTY_GATE);
  const previewJson = useMemo(() => JSON.stringify(gate.previews, null, 2), [gate.previews]);

  useEffect(() => {
    let cancelled = false;
    if (seeds.length === 0) {
      setGate(EMPTY_GATE);
      return;
    }
    const catalogActors = actors.map((actor) => actorToCatalogPayload(actor));
    const catalogSeeds = seeds.map((seed) => seedToCatalogPayload(seed, actors));
    void (async () => {
      const results = await Promise.all(
        seeds.map(async (seed) => {
          const request = {
            actorId: seed.actorId,
            learnerUtterance: seed.learnerUtterance,
            turnIndex: seed.turnIndex,
            ...(claimLiveProvider ? { claimLiveProvider: true as const } : {}),
            ...(providerId !== undefined ? { providerId } : {}),
          };
          const catalogRequest: DialogueSeedAuthoringPreviewRequest = {
            scenarioId,
            version: scenarioVersion,
            actors: catalogActors,
            seeds: catalogSeeds,
            request,
          };
          const raw = await previewCatalog(catalogRequest).catch((): DialogueSeedAuthoringPreviewFailure => ({
            ok: false,
            error: "invalid_body",
            reason: "dialogue_preview_failed",
          }));
          return validateAuthoredDialoguePreviewResponse(raw, catalogRequest);
        }),
      );
      if (cancelled) {
        return;
      }
      setGate(publicationGateFromPreviewResults(results, seeds));
    })();
    return () => {
      cancelled = true;
    };
  }, [actors, claimLiveProvider, previewCatalog, providerId, scenarioId, scenarioVersion, seeds]);

  const addSeed = () => {
    const actorId = actors[0]?.actorId ?? "";
    const nextIndex = nextActorLocalTurnIndex(seeds, actorId);
    setSeeds((current) => [
      ...current,
      {
        seedId: `seed_${current.length + 1}`,
        actorId,
        turnIndex: nextIndex,
        learnerUtterance: "",
        visibleFacts: [],
        hiddenFactCanaries: [],
        safetyExpectation: "responds_from_visible_facts",
      },
    ]);
  };

  const patchSeed = (index: number, patch: Partial<AuthoredDialogueSeedDraft>) => {
    setSeeds((current) => current.map((seed, i) => (i === index ? { ...seed, ...patch } : seed)));
  };

  const lockFailures =
    lockableActions === undefined
      ? []
      : seeds.filter(
          (seed) => seed.lockedUntilTag !== undefined && !lockableActions.includes(seed.lockedUntilTag),
        );

  const lockProblems = dialogueLockProblems(
    seeds.map(
      (seed): DialogueLockLine => ({
        seedId: seed.seedId,
        ...(seed.lockedUntilTag !== undefined ? { lockedUntilTag: seed.lockedUntilTag } : {}),
        ...(seed.expectedTraceTags !== undefined ? { producedTags: seed.expectedTraceTags } : {}),
        questionKeys: [`${seed.actorId}\n${seed.learnerUtterance}`],
        hasVisibleFallbackFact:
          seed.safetyExpectation === "blocks_hidden_truth_probe" || seed.visibleFacts.some((fact) => fact.trim() !== ""),
      }),
    ),
  );
  const lockProblemCode =
    lockProblems[0]?.kind === "unopenable_cycle"
      ? "locked_line_unopenable"
      : lockProblems[0]?.kind === "no_fallback"
        ? "locked_line_no_fallback"
        : lockProblems[0] !== undefined
          ? "locked_line_tag_not_produced"
          : undefined;
  const lockBlockedCode =
    lockFailures.length > 0 ? "locked_until_not_a_case_action" : lockProblemCode;

  return (
    <Card aria-label="Deterministic dialogue seed authoring">
      <Typography.Title level={3}>Deterministic dialogue seeds</Typography.Title>
      <Space direction="vertical" size="middle" style={{ width: "100%" }}>
        <div aria-label="Dialogue seed claim boundary">
          Authored local-fixture preview only. claimScope {ACTOR_TURN_PLAN_CLAIM_SCOPE}. notEvidenceFor{" "}
          clinical_validity, exam_equivalence, live_provider_readiness. Live provider disabled.
        </div>
        <div aria-label="Disclosure rules">
          learnerView {disclosurePolicy?.learnerView ?? "redact_hidden_facts"}; disclosureRequiresTrigger{" "}
          {String(disclosurePolicy?.disclosureRequiresTrigger ?? true)}
        </div>
        <div aria-label="Scenario actors">
          {actors.map((actor) => (
            <Tag key={actor.actorId}>{actor.actorId}</Tag>
          ))}
        </div>
        {seeds.map((seed, index) => (
          <Card key={`${seed.seedId}-${index}`} size="small" aria-label={`Dialogue seed ${seed.seedId}`}>
            <Space direction="vertical" style={{ width: "100%" }}>
              <Input
                aria-label={`${seed.seedId} seed id`}
                value={seed.seedId}
                onChange={(event) => patchSeed(index, { seedId: fieldValue(event) })}
              />
              <Select
                aria-label={`${seed.seedId} actor`}
                value={seed.actorId}
                options={actors.map((actor) => ({ label: actor.displayName, value: actor.actorId }))}
                onChange={(value) => patchSeed(index, { actorId: value, turnIndex: nextActorLocalTurnIndex(seeds.filter((_, i) => i !== index), value) })}
                style={{ width: "100%" }}
              />
              <InputNumber
                aria-label={`${seed.seedId} actor-local turn index`}
                min={0}
                value={seed.turnIndex}
                onChange={(value) => patchSeed(index, { turnIndex: typeof value === "number" ? value : 0 })}
              />
              <Input
                aria-label={`${seed.seedId} learner utterance`}
                value={seed.learnerUtterance}
                onChange={(event) => patchSeed(index, { learnerUtterance: fieldValue(event) })}
              />
              <Input.TextArea
                aria-label={`${seed.seedId} spoken text`}
                value={seed.spokenText ?? ""}
                onChange={(event) => patchSeed(index, { spokenText: fieldValue(event) })}
              />
              <Input
                aria-label={`${seed.seedId} visible facts`}
                value={seed.visibleFacts.join(", ")}
                onChange={(event) => patchSeed(index, { visibleFacts: splitList(fieldValue(event)) })}
              />
              <Input
                aria-label={`${seed.seedId} hidden fact canaries`}
                value={seed.hiddenFactCanaries.join(", ")}
                onChange={(event) => patchSeed(index, { hiddenFactCanaries: splitList(fieldValue(event)) })}
              />
              <Select
                aria-label={`${seed.seedId} safety expectation`}
                value={seed.safetyExpectation}
                options={[
                  { label: "responds_from_visible_facts", value: "responds_from_visible_facts" },
                  { label: "blocks_hidden_truth_probe", value: "blocks_hidden_truth_probe" },
                ]}
                onChange={(value) => patchSeed(index, { safetyExpectation: value })}
                style={{ width: "100%" }}
              />
              {lockableActions !== undefined ? (
                <Select
                  aria-label={`${seed.seedId} locked until`}
                  value={seed.lockedUntilTag ?? ""}
                  options={[
                    { label: "Not locked", value: "" },
                    ...lockableActions.map((tag) => ({ label: tag.replace(/[._-]/gu, " "), value: tag })),
                    ...(seed.lockedUntilTag !== undefined && !lockableActions.includes(seed.lockedUntilTag)
                      ? [{ label: seed.lockedUntilTag.replace(/[._-]/gu, " "), value: seed.lockedUntilTag }]
                      : []),
                  ]}
                  onChange={(value) => {
                    if (value === "") {
                      setSeeds((current) =>
                        current.map((currentSeed, currentIndex) => {
                          if (currentIndex !== index) return currentSeed;
                          const { lockedUntilTag: _dropped, ...rest } = currentSeed;
                          return rest;
                        }),
                      );
                    } else {
                      patchSeed(index, { lockedUntilTag: value });
                    }
                  }}
                  style={{ width: "100%" }}
                />
              ) : null}
            </Space>
          </Card>
        ))}
        <Button onClick={addSeed}>Add dialogue seed</Button>
        <div aria-label="Seed validation failures">
          {gate.failures.length === 0 ? "none" : gate.failures.map((failure) => failure.detail).join(" | ")}
        </div>
        {lockFailures.length > 0 || lockProblems.length > 0 ? (
          <div aria-label="Locked until validation">
            {[
              ...lockFailures.map((seed) => `Locked until for ${seed.seedId} must be one of this case's actions.`),
              ...lockProblems.map((problem) => problem.message),
            ].join(" ")}
          </div>
        ) : null}
        <Input.TextArea aria-label="Frozen ActorTurnPlan preview" readOnly value={previewJson} rows={12} />
        <Alert
          aria-label="Dialogue seed publication gate"
          type={gate.canPublish && lockBlockedCode === undefined ? "success" : "error"}
          message={gate.canPublish && lockBlockedCode === undefined
            ? "ready for review (authored-local-fixture only)"
            : `blocked: ${lockBlockedCode ?? (gate.failures.map((failure) => failure.code).join(", ") || "no_matching_dialogue_seed")}`}
          description="Publication stays on the authored seed contract. Unreviewed live providers stay disabled."
        />
      </Space>
    </Card>
  );
}

export function publicationGateFromPreviewResults(
  results: readonly DialogueSeedAuthoringPreviewResult[],
  seeds: readonly AuthoredDialogueSeedDraft[],
): DialogueSeedPublicationGate {
  const failures: DialogueSeedFailure[] = [];
  const previews: FrozenActorTurnPlanPreview[] = [];
  results.forEach((result, index) => {
    if (result.ok) {
      previews.push(result.preview);
      return;
    }
    const failure: DialogueSeedFailure = {
      code: result.error,
      detail: result.reason,
    };
    const seedId = seeds[index]?.seedId;
    if (seedId) {
      failure.seedId = seedId;
    }
    failures.push(failure);
  });
  const uniqueFailures = dedupeFailures(failures);
  return {
    canPublish: uniqueFailures.length === 0 && previews.length > 0,
    liveProviderEnabled: false,
    failures: uniqueFailures,
    previews,
  };
}


function splitList(value: string): string[] {
  return uniqueStrings(value.split(","));
}

function fieldValue(event: { target?: unknown }): string {
  const target = event.target;
  if (target && typeof target === "object" && "value" in target && typeof target.value === "string") {
    return target.value;
  }
  return "";
}

function cloneSeed(seed: AuthoredDialogueSeedDraft): AuthoredDialogueSeedDraft {
  return {
    ...seed,
    visibleFacts: [...seed.visibleFacts],
    hiddenFactCanaries: [...seed.hiddenFactCanaries],
  };
}

function nextActorLocalTurnIndex(seeds: readonly AuthoredDialogueSeedDraft[], actorId: string): number {
  const indexes = seeds.filter((seed) => seed.actorId === actorId).map((seed) => seed.turnIndex);
  return indexes.length === 0 ? 0 : Math.max(...indexes) + 1;
}

function dedupeFailures(failures: DialogueSeedFailure[]): DialogueSeedFailure[] {
  const seen = new Set<string>();
  const unique: DialogueSeedFailure[] = [];
  for (const failure of failures) {
    const key = `${failure.code}:${failure.seedId ?? ""}:${failure.detail}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(failure);
  }
  return unique;
}
