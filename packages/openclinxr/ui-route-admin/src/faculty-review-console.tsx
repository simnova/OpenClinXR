import type { EncounterSnapshot, SyncConnection } from "@openclinxr/xr-sync-client";
import { connect } from "@openclinxr/xr-sync-client";
import { Button, Card, Checkbox, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import type { AdminControlPlaneClient } from "@openclinxr/ui-route-shared";
import { useExamRoom } from "./use-exam-room.js";
import { useSearchParams } from "react-router";

/**
 * Faculty review console: joins a finished encounter room as faculty over the
 * existing C13/C14 review protocol (review rubric; finalize-review) and
 * renders the same facts the sync probes render — station turn counts from
 * lobbyStations, the per-station score badges from the probe-c13
 * `rubric: ... || scored: ...` facts, and the sign-off state from the
 * probe-c14 `signoff:finalized/open` fact. Faculty-readable labels render as
 * block elements (one per line); the machine tokens ride on data-*
 * attributes on the same elements. Finalize sends finalize-review and shows
 * the server-acked serverTs as an ISO string (never the client clock), with
 * the raw ms on data-server-ts and title. The ?rubric= param supplies only
 * id->label; per-item checked state comes from the server lobbyScores items
 * (one rubric line per station, server values win over the param), so no new
 * protocol messages and no new server state.
 */
export interface FacultyReviewRubricItem {
  id: string;
  label: string;
  checked: boolean;
}

export interface FacultyReviewConsoleProps {
  getTicket?: () => Promise<string>;
  syncUrl: string;
  rubric?: FacultyReviewRubricItem[];
  connectFn?: typeof connect;
}

/**
 * Faculty-readable station name: "station-1" renders as "Station 1".
 * Unknown id shapes render verbatim (never blank).
 */
function stationDisplayName(stationId: string): string {
  const match = /-(\d+)$/.exec(stationId);
  return match ? `Station ${match[1]}` : stationId;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function FacultyReviewConsole({
  getTicket,
  syncUrl,
  rubric = [],
  connectFn = connect,
}: FacultyReviewConsoleProps): React.ReactElement {
  const [snapshot, setSnapshot] = useState<EncounterSnapshot | null>(null);
  const [finalizedTs, setFinalizedTs] = useState<number | null>(null);
  const [rejectReason, setRejectReason] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [finalizeError, setFinalizeError] = useState<string | null>(null);
  const [sending, setSending] = useState<boolean>(false);
  const connectionRef = useRef<SyncConnection | null>(null);

  useEffect(() => {
    if (syncUrl === "") {
      return;
    }
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    let connection: SyncConnection | undefined;
    setConnectionError(null);
    void connectFn(syncUrl, { roomOptions: { reviewLobby: true }, ...(getTicket ? { getTicket } : {}) }).then(
      (next) => {
        if (cancelled) {
          void next.leave().catch(() => undefined);
          return;
        }
        connection = next;
        connectionRef.current = next;
        unsubscribe = next.onState((state) => {
          if (!cancelled) {
            setSnapshot(state);
          }
        });
      },
      (error) => {
        if (!cancelled) {
          const message = errorMessage(error);
          setConnectionError(!getTicket ? message : message.includes("exam-unfinished")
            ? "No completed exam is available for review. Finish the exam and reload this page."
            : "Check your faculty access and confirm that the exam room has a recorded exam configured for review.");
        }
      },
    );
    return () => {
      cancelled = true;
      connectionRef.current = null;
      unsubscribe?.();
      void connection?.leave().catch(() => undefined);
    };
  }, [connectFn, getTicket, syncUrl]);

  const [replayError, setReplayError] = useState<string | null>(null);
  const [marks, setMarks] = useState<Record<string, boolean>>({});
  const [locked, setLocked] = useState(false);
  const [saved, setSaved] = useState(false);
  async function saveScore(): Promise<void> {
    const connection = connectionRef.current;
    if (!connection || sending || locked || !snapshot?.replayDone) return;
    const items = Object.fromEntries((snapshot.replayRubric ?? []).map(({ id }) => [id, marks[id] === true]));
    setSending(true);
    setReplayError(null);
    try {
      const result = await connection.sendIntent("score-station", { items });
      if (result.status === "ack") setSaved(true);
      else setReplayError(result.reason);
    } catch (error) {
      setReplayError(errorMessage(error));
    } finally {
      setSending(false);
    }
  }

  async function replay(stationId?: string): Promise<void> {
    if (stationId !== undefined) {
      const prior = snapshot?.lobbyScores?.find((score) => score.stationId === stationId);
      setMarks(Object.fromEntries((prior?.items ?? []).map(({ id, checked }) => [id, checked])));
      setLocked(snapshot?.reviewFinalized === true || finalizedTs !== null);
      setSaved(false);
    }
    setReplayError(null);
    const connection = connectionRef.current;
    if (!connection) return;
    try {
      const result = await (stationId === undefined
        ? connection.sendIntent("return-to-lobby", {})
        : connection.sendIntent("select-station", { stationId }));
      if (result.status !== "ack") setReplayError(result.reason);
    } catch (error) {
      setReplayError(errorMessage(error));
    }
  }

  if (snapshot?.mode === "replay") {
    return <Card title={`Replay · ${stationDisplayName(snapshot.stationId ?? "")}`}>
      <p aria-live="polite">{snapshot.replayDone ? "Replay complete" : `Turn ${snapshot.turnId} · ${snapshot.turnOwner}`}</p>
      {Object.entries(snapshot.actors).map(([id, actor]) => actor.caption ?
        <p key={id}>{actor.displayName || id}: {actor.caption}</p> : null)}
      {snapshot.lastTurnInterruption && <p>{snapshot.lastTurnInterruption}</p>}
      {snapshot.replayRubric?.length ? (
        <fieldset disabled={locked || sending}>
          <legend>Station rubric</legend>
          {snapshot.replayRubric.map(({ id, label }) => {
            const coverage = snapshot.replayRubricCoverage?.find((row) => row.id === id);
            return <p key={id}>
              <Checkbox checked={marks[id] === true} disabled={locked || sending} onChange={(event) => {
                setMarks({ ...marks, [id]: event.target.checked });
                setSaved(false);
              }}>{label}</Checkbox>
              {coverage && ` · Observed ${coverage.observedCount} of ${coverage.requiredCount}`}
            </p>;
          })}
          <Button disabled={locked || !snapshot.replayDone || sending || saved} onClick={() => void saveScore()}>Save score</Button>
          {saved && <p role="status">Score saved</p>}
        </fieldset>
      ) : <p>No station rubric available.</p>}
      {replayError && <p role="alert">{replayError}</p>}
      <Button disabled={!snapshot.replayDone || sending} onClick={() => void replay()}>Back to review lobby</Button>
    </Card>;
  }

  if (connectionError) {
    return <Card title="Faculty Review Console"><p role="alert">Review connection failed: {connectionError}</p></Card>;
  }
  const stations = snapshot?.lobbyStations ?? [];
  const scores = snapshot?.lobbyScores ?? [];
  const signoffToken = snapshot?.reviewFinalized === true ? "signoff:finalized" : "signoff:open";
  const signoffLabel = snapshot?.reviewFinalized === true ? "Sign-off: finalized" : "Sign-off: open";
  // The ?rubric= param is caller-supplied, so it names the items only
  // (id->label). Check values come from the server lobbyScores items; a
  // station with no valid score file has no items and renders "not scored".
  const rubricToken = rubric.map((item) => item.id).join(" | ");
  const rubricLabel = rubric.length > 0 ? `Rubric items: ${rubric.map((item) => item.label).join(" · ")}` : "Rubric items: -";
  const scoredToken = scores.map((badge) => `${badge.stationId}:${badge.checkedCount}`).join(" | ");
  const scoredLabel =
    scores.length > 0
      ? `Scores: ${scores.map((badge) => `${stationDisplayName(badge.stationId)}: ${badge.checkedCount}`).join(" · ")}`
      : "Scores: -";
  const labelById = new Map(rubric.map((item) => [item.id, item.label]));
  const badgeByStation = new Map(scores.map((badge) => [badge.stationId, badge]));
  const stationScoreRows = stations.map((station) => {
    const badge = badgeByStation.get(station.stationId);
    const items = badge?.items ?? [];
    if (items.length > 0) {
      const parts = items.map((item) => `${labelById.get(item.id) ?? item.id} ${item.checked ? "✓" : "✗"}`);
      return { stationId: station.stationId, text: `${stationDisplayName(station.stationId)}: ${parts.join(", ")}` };
    }
    if (badge !== undefined) {
      return { stationId: station.stationId, text: `${stationDisplayName(station.stationId)}: ${badge.checkedCount} checked` };
    }
    return { stationId: station.stationId, text: `${stationDisplayName(station.stationId)}: not scored` };
  });

  const finalize = (): void => {
    const connection = connectionRef.current;
    if (connection === null || sending) {
      return;
    }
    setSending(true);
    setRejectReason(null);
    setFinalizeError(null);
    void connection
      .sendIntent("finalize-review", {})
      .then(
        (result) => {
          if (result.status === "ack") {
            setFinalizedTs(result.serverTs);
          } else {
            setRejectReason(result.reason);
          }
        },
        (error) => {
          setFinalizeError(errorMessage(error));
        },
      )
      .finally(() => {
        setSending(false);
      });
  };

  // F1: one block element per fact line, in order: sign-off, stations,
  // rubric, scored, station scores, action row, finalized, reject. Plain
  // block elements (never adjacent inline Text) so labels cannot fuse lines.
  return (
    <Card title="Faculty Review Console">
      <Typography.Paragraph>
        Faculty sign-off over the synced review lobby: stations, rubric, scores, then finalize.
      </Typography.Paragraph>
      {syncUrl === "" ? <Typography.Paragraph>Provide ?sync=ws://... to join the review lobby.</Typography.Paragraph> : null}
      {getTicket ? <p>One exam can be reviewed at a time: the first one finished since the exam server last started.</p> : null}
      <p data-signoff={signoffToken}>{signoffLabel}</p>
      <ul aria-label="Review stations">
        {stations.map((station) => (
          <li key={station.stationId}>{`${stationDisplayName(station.stationId)}: ${station.turnCount} turns`}</li>
        ))}
      </ul>
      {replayError && <p role="alert">{replayError}</p>}
      <ul aria-label="Station notes and replay">
        {stations.map((station) => {
          const name = stationDisplayName(station.stationId);
          const source = station.noteSource === "draft-cut-short" ? "auto-collected draft, cut short because the last edit exceeded the limit"
            : station.noteSource === "draft" ? "auto-collected draft at time end"
            : station.noteSource === "explicit" ? "submitted by learner" : "source unknown";
          return <li key={station.stationId} data-note-source={station.noteSource}>
            {name} · {station.notePresent ? `Note ${source} (${station.noteChars} characters)` : "No note"}{" "}
            {station.available === false ? station.unavailableReason || "Replay unavailable" :
              <Button onClick={() => void replay(station.stationId)}>Replay {name}</Button>}
          </li>;
        })}
      </ul>
      <p data-rubric={rubricToken}>{rubricLabel}</p>
      <p data-scored={scoredToken}>{scoredLabel}</p>
      <ul aria-label="Station scores">
        {stationScoreRows.map((row) => (
          <li key={row.stationId} data-station={row.stationId}>{row.text}</li>
        ))}
      </ul>
      <div style={{ marginBottom: "1em" }}>
        <Button onClick={finalize} disabled={!snapshot || sending || finalizedTs !== null || snapshot.reviewFinalized === true}>
          Finalize
        </Button>
      </div>
      {finalizedTs === null ? null : (
        <p data-server-ts={String(finalizedTs)} title={String(finalizedTs)}>{`Finalized at ${new Date(finalizedTs).toISOString()}`}</p>
      )}
      {rejectReason === null ? null : <p>{`Finalize rejected: ${rejectReason}`}</p>}
      {finalizeError === null ? null : <p>{`Finalize failed: ${finalizeError}`}</p>}
    </Card>
  );
}

/** The /faculty-review route: reads ?sync= and ?rubric= and renders the console. */
export function FacultyReviewRoute({ client }: {
  client?: Pick<AdminControlPlaneClient, "getExamRoom" | "getReviewTicket">;
} = {}): React.ReactElement {
  const [searchParams] = useSearchParams();
  const syncUrl = searchParams.get("sync") ?? "";
  const rubric = parseFacultyRubricParam(searchParams.get("rubric"));
  // Never send a faculty ticket to a caller-supplied sync address.
  const discovered = useExamRoom(syncUrl ? undefined : client?.getExamRoom);
  if (syncUrl) return <FacultyReviewConsole key={syncUrl} syncUrl={syncUrl} rubric={rubric} />;
  if (discovered === null) return <p>Finding the review room…</p>;
  if (!discovered || !client?.getReviewTicket) return <p>Review room unavailable. Check your faculty access and room configuration.</p>;
  const hosted = discovered.replace(/\/$/u, "") + "/review";
  return <FacultyReviewConsole key={`hosted-${hosted}`} syncUrl={hosted} rubric={rubric} getTicket={client.getReviewTicket} />;
}

/**
 * Parse the ?rubric= page parameter (JSON array of { id, label, checked },
 * the same shape the C14 probe route carries in rr1-run.mjs c14HostReviewUrl).
 * Malformed input yields an empty checklist, never a throw.
 */
function parseFacultyRubricParam(raw: string | null): FacultyReviewRubricItem[] {
  if (raw === null || raw === "") {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const items: FacultyReviewRubricItem[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) {
        continue;
      }
      const record = entry as Record<string, unknown>;
      if (typeof record["id"] !== "string" || typeof record["label"] !== "string") {
        continue;
      }
      items.push({ id: record["id"], label: record["label"], checked: record["checked"] === true });
    }
    return items;
  } catch {
    return [];
  }
}
