/**
 * LAY1: the floor plan on Check the recipe.
 *
 * Draws the room_layout plan top-down, to scale: room, door swing, wall
 * fixtures, each item with its name and working-space outlines. Faculty can
 * move an item by dragging it, by the arrow buttons, or by keyboard
 * (Tab to an item, arrow keys move 0.1 m — Shift for 0.5 m — R turns 90°).
 * Every move re-checks locally at once (the same pure checker the planner
 * uses) and saves as a recipe pick through the normal param route, so the
 * server recompiles the plan with the move kept.
 */
import type { RecipeNode } from "@openclinxr/factory-station-core/recipe-graph";
import {
  checkRoomLayoutPlan,
  deriveWorkingSpaces,
  type RoomLayoutPlacedItem,
  type RoomLayoutPlan,
} from "@openclinxr/factory-stations/room-layout";
import { Button, Select, Tag, Typography } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const SUPPORT_OPTIONS = [
  { value: "bed", label: "Bed" },
  { value: "stretcher", label: "Trolley" },
  { value: "exam_table", label: "Exam table" },
  { value: "chair", label: "Chair" },
  { value: "none", label: "Standing" },
];

const KIND_FILL: Record<string, string> = {
  support: "#dbeafe",
  chair: "#dcfce7",
  equipment: "#fee2e2",
  person: "#fef9c3",
  learner: "#e9d5ff",
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function frontVector(rotationDeg: number): { x: number; z: number } {
  const rot = ((rotationDeg % 360) + 360) % 360;
  if (rot === 90) return { x: -1, z: 0 };
  if (rot === 180) return { x: 0, z: -1 };
  if (rot === 270) return { x: 1, z: 0 };
  return { x: 0, z: 1 };
}

export function parseRoomLayoutPlan(node: RecipeNode | undefined): RoomLayoutPlan | undefined {
  const raw = node?.params.find((p) => p.dest === "plan")?.value;
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  try {
    const parsed = JSON.parse(raw) as RoomLayoutPlan;
    return parsed.schema === "openclinxr.room-layout.v1" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function RoomLayoutPanel({
  plan: serverPlan,
  layoutNode,
  busy,
  onMove,
  onSuggest,
}: {
  plan: RoomLayoutPlan;
  layoutNode: RecipeNode;
  busy: boolean;
  onMove: (itemId: string, value: string) => void;
  onSuggest: (value: string) => void;
}): React.ReactElement {
  const [items, setItems] = useState<RoomLayoutPlacedItem[]>(serverPlan.items);
  const [selectedId, setSelectedId] = useState<string | undefined>(serverPlan.items[0]?.itemId);
  const [localProblems, setLocalProblems] = useState<string[] | undefined>(undefined);
  const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{ itemId: string; dx: number; dz: number; latest?: RoomLayoutPlacedItem | undefined } | undefined>(undefined);

  // The checklist parses the plan again on every render, so compare the contents: only a changed
  // server plan may replace what faculty just moved.
  const serverItemsKey = JSON.stringify(serverPlan.items);
  useEffect(() => {
    setItems(JSON.parse(serverItemsKey) as RoomLayoutPlacedItem[]);
    setLocalProblems(undefined);
  }, [serverItemsKey]);

  const plan = useMemo<RoomLayoutPlan>(() => ({ ...serverPlan, items }), [serverPlan, items]);
  const problems = localProblems ?? plan.problems;
  const assumptionRows = useMemo(
    () => new Set(serverPlan.workingSpaceTable.filter((r) => r.assumption).map((r) => r.id)),
    [serverPlan],
  );

  const saveItem = useCallback(
    (item: RoomLayoutPlacedItem): void => {
      clearTimeout(saveTimers.current.get(item.itemId));
      saveTimers.current.set(
        item.itemId,
        setTimeout(() => {
          onMove(item.itemId, `${round2(item.centre.x)},${round2(item.centre.z)},${item.rotationDeg}`);
        }, 250),
      );
    },
    [onMove],
  );

  const applyLocal = useCallback(
    (itemId: string, centre: { x: number; z: number }, rotationDeg: number): RoomLayoutPlacedItem | undefined => {
      const rounded = { x: round2(centre.x), z: round2(centre.z) };
      const rot = ((rotationDeg % 360) + 360) % 360;
      let updated: RoomLayoutPlacedItem | undefined;
      const next = items.map((item) => {
        if (item.itemId !== itemId) return item;
        const swapped = rot === 90 || rot === 270;
        updated = {
          ...item,
          centre: rounded,
          rotationDeg: rot,
          footprint: swapped ? { w: item.localD, d: item.localW } : { w: item.localW, d: item.localD },
          moved: true,
          workingSpaces: deriveWorkingSpaces({
            kind: item.kind,
            ...(item.supportKind !== undefined ? { supportKind: item.supportKind } : {}),
            centre: rounded,
            localW: item.localW,
            localD: item.localD,
            rotationDeg: rot,
          }),
        };
        return updated;
      });
      setItems(next);
      // Local re-check at once, on the updated items.
      setLocalProblems(checkRoomLayoutPlan({ ...serverPlan, items: next }));
      return updated;
    },
    [items, serverPlan],
  );

  const moveSelected = useCallback(
    (dx: number, dz: number): void => {
      const item = items.find((i) => i.itemId === selectedId);
      if (item === undefined) return;
      const updated = applyLocal(item.itemId, { x: item.centre.x + dx, z: item.centre.z + dz }, item.rotationDeg);
      if (updated !== undefined) saveItem(updated);
    },
    [items, selectedId, applyLocal, saveItem],
  );

  const turnSelected = useCallback((): void => {
    const item = items.find((i) => i.itemId === selectedId);
    if (item === undefined) return;
    const updated = applyLocal(item.itemId, item.centre, item.rotationDeg + 90);
    if (updated !== undefined) saveItem(updated);
  }, [items, selectedId, applyLocal, saveItem]);

  const planPointFromEvent = useCallback(
    (event: React.PointerEvent): { x: number; z: number } | undefined => {
      const svg = svgRef.current;
      if (svg === null) return undefined;
      const rect = svg.getBoundingClientRect();
      const vbW = plan.room.widthM + 0.8;
      const vbH = plan.room.depthM + 1.25;
      const scale = Math.min(rect.width / vbW, rect.height / vbH);
      const offX = (rect.width - vbW * scale) / 2;
      const offY = (rect.height - vbH * scale) / 2;
      const svgX = (event.clientX - rect.left - offX) / scale;
      const svgY = (event.clientY - rect.top - offY) / scale;
      return { x: svgX - 0.4, z: svgY - 0.55 };
    },
    [plan.room.widthM, plan.room.depthM],
  );

  const onItemKeyDown = (event: React.KeyboardEvent, item: RoomLayoutPlacedItem): void => {
    const step = event.shiftKey ? 0.5 : 0.1;
    let handled = true;
    if (event.key === "ArrowLeft") moveSelectedBy(item, -step, 0);
    else if (event.key === "ArrowRight") moveSelectedBy(item, step, 0);
    else if (event.key === "ArrowUp") moveSelectedBy(item, 0, -step);
    else if (event.key === "ArrowDown") moveSelectedBy(item, 0, step);
    else if (event.key === "r" || event.key === "R") {
      const updated = applyLocal(item.itemId, item.centre, item.rotationDeg + 90);
      if (updated !== undefined) saveItem(updated);
    } else handled = false;
    if (handled) event.preventDefault();
  };

  const moveSelectedBy = (item: RoomLayoutPlacedItem, dx: number, dz: number): void => {
    setSelectedId(item.itemId);
    const updated = applyLocal(item.itemId, { x: item.centre.x + dx, z: item.centre.z + dz }, item.rotationDeg);
    if (updated !== undefined) saveItem(updated);
  };

  const W = plan.room.widthM;
  const D = plan.room.depthM;
  const gridXs = Array.from({ length: Math.floor(W) + 1 }, (_unused, i) => i);
  const gridZs = Array.from({ length: Math.floor(D) + 1 }, (_unused, i) => i);
  const OX = 0.4;
  const OY = 0.55;
  const door = plan.room.door;
  const hingeSvgX = OX + door.hingeX;
  const bottomSvgY = OY + D;
  const selected = items.find((i) => i.itemId === selectedId);
  const suggestionParam = layoutNode.params.find((p) => p.dest === "supportSuggestion");
  const otherProblems = problems.filter((p) => p !== plan.refusal);

  return (
    <div style={{ marginTop: 10 }}>
      <Typography.Text strong>Floor plan</Typography.Text>{" "}
      <Typography.Text type="secondary">
        {`${W.toFixed(1)} × ${D.toFixed(1)} m ${plan.roomTypeLabel}`} — planned before the room is built.
      </Typography.Text>
      {plan.refusal !== undefined ? (
        <div role="alert" style={{ marginTop: 6 }}>
          <Typography.Text type="danger">{plan.refusal}</Typography.Text>
        </div>
      ) : null}
      {plan.differsText.length > 0 ? (
        <div style={{ marginTop: 6 }}>
          <Typography.Text type="secondary">{plan.differsText}</Typography.Text>
        </div>
      ) : null}
      {otherProblems.length > 0 ? (
        <ul aria-label="Floor plan problems" style={{ margin: "6px 0", paddingLeft: 18 }}>
          {otherProblems.map((problem) => (
            <li key={problem}>
              <Typography.Text type="danger">{problem}</Typography.Text>
            </li>
          ))}
        </ul>
      ) : plan.refusal === undefined ? (
        <div role="status" style={{ marginTop: 6 }}>
          <Typography.Text>Everything fits, with its working space clear.</Typography.Text>
        </div>
      ) : null}

      <svg
        ref={svgRef}
        role="img"
        aria-label={`Floor plan, ${W} by ${D} metres. ${plan.items.length} items placed.`}
        viewBox={`0 0 ${W + 0.8} ${D + 1.25}`}
        style={{ width: "100%", maxWidth: 640, background: "#f8fafc", border: "1px solid #d9d9d9", borderRadius: 8, marginTop: 8 }}
        onPointerMove={(event) => {
          const drag = dragRef.current;
          if (drag === undefined) return;
          const point = planPointFromEvent(event);
          if (point === undefined) return;
          drag.latest = applyLocal(drag.itemId, { x: point.x - drag.dx, z: point.z - drag.dz }, items.find((i) => i.itemId === drag.itemId)?.rotationDeg ?? 0);
        }}
        onPointerUp={() => {
          const drag = dragRef.current;
          dragRef.current = undefined;
          if (drag?.latest !== undefined) saveItem(drag.latest);
        }}
      >
        {/* metre grid */}
        {gridXs.map((x) => (
          <line key={`gx-${x}`} x1={OX + x} y1={OY} x2={OX + x} y2={OY + D} stroke="#e5e7eb" strokeWidth={0.02} />
        ))}
        {gridZs.map((z) => (
          <line key={`gz-${z}`} x1={OX} y1={OY + z} x2={OX + W} y2={OY + z} stroke="#e5e7eb" strokeWidth={0.02} />
        ))}
        {/* working spaces first, under the items */}
        {plan.items.flatMap((item) =>
          item.workingSpaces.map((strip) => (
            <rect
              key={`${item.itemId}-${strip.id}`}
              x={OX + strip.rect.x}
              y={OY + strip.rect.z}
              width={strip.rect.w}
              height={strip.rect.d}
              fill={assumptionRows.has(strip.sourceRowId) ? "rgba(148,163,184,0.13)" : "rgba(37,99,235,0.10)"}
              stroke={assumptionRows.has(strip.sourceRowId) ? "#94a3b8" : "#2563eb"}
              strokeWidth={0.025}
              strokeDasharray="0.12 0.07"
            >
              <title>{`${strip.label} for ${item.name}`}</title>
            </rect>
          )),
        )}
        {/* room outline with a door gap */}
        <rect x={OX} y={OY} width={W} height={D} fill="white" fillOpacity={0.55} stroke="#111827" strokeWidth={0.045} />
        <rect x={hingeSvgX} y={bottomSvgY - 0.03} width={door.widthM} height={0.06} fill="white" stroke="none" />
        {/* door swing */}
        <path
          d={`M ${hingeSvgX} ${bottomSvgY} L ${hingeSvgX + door.widthM} ${bottomSvgY} A ${door.widthM} ${door.widthM} 0 0 0 ${hingeSvgX} ${bottomSvgY - door.widthM} Z`}
          fill="rgba(245,158,11,0.13)"
          stroke="#d97706"
          strokeWidth={0.025}
          strokeDasharray="0.1 0.06"
        >
          <title>Door swing</title>
        </path>
        <text x={hingeSvgX + door.widthM / 2} y={bottomSvgY + 0.32} fontSize={0.17} textAnchor="middle" fill="#92400e">
          door
        </text>
        {/* wall fixtures: the services panel on the west (bed head) wall, a clock on the north wall */}
        {plan.room.wallFixtures.map((fixture) => {
          const west = fixture.wall === "west";
          const middle = fixture.fromM + fixture.lengthM / 2;
          const x = OX + (west ? 0.17 : middle);
          const y = OY + (west ? middle : 0.18);
          return (
            <g key={`${fixture.name}-${fixture.fromM}`}>
              <rect
                x={west ? OX : OX + fixture.fromM}
                y={west ? OY + fixture.fromM : OY}
                width={west ? 0.25 : fixture.lengthM}
                height={west ? fixture.lengthM : 0.25}
                fill="#fde68a"
                stroke="#d97706"
                strokeWidth={0.02}
              >
                <title>{fixture.name}</title>
              </rect>
              <text
                x={x}
                y={y}
                fontSize={Math.min(0.13, fixture.lengthM / (fixture.name.length * 0.6))}
                textAnchor="middle"
                fill="#92400e"
                {...(west ? { transform: `rotate(-90 ${x} ${y})` } : {})}
              >
                {fixture.name}
              </text>
            </g>
          );
        })}
        {/* items */}
        {plan.items.map((item) => {
          const rect = {
            x: item.centre.x - item.footprint.w / 2,
            z: item.centre.z - item.footprint.d / 2,
          };
          const isSelected = item.itemId === selectedId;
          const front = frontVector(item.rotationDeg);
          const frontLen = (front.x === 0 ? item.footprint.d : item.footprint.w) / 2;
          const label = item.kind === "support" || item.kind === "chair" ? (item.name.split(" — ")[0] ?? item.name) : item.name;
          return (
            // biome-ignore lint/a11y/useSemanticElements: an SVG <g> cannot be a <button>; role+tabIndex+keys give the same keyboard contract.
            <g
              key={item.itemId}
              tabIndex={0}
              role="button"
              aria-label={`${item.name}. Use arrow keys to move, R to turn.`}
              style={{ cursor: "grab", outline: "none" }}
              onFocus={() => setSelectedId(item.itemId)}
              onKeyDown={(event) => onItemKeyDown(event, item)}
              onPointerDown={(event) => {
                const point = planPointFromEvent(event);
                if (point === undefined) return;
                setSelectedId(item.itemId);
                dragRef.current = { itemId: item.itemId, dx: point.x - item.centre.x, dz: point.z - item.centre.z };
                (event.target as Element).setPointerCapture?.(event.pointerId);
              }}
            >
              <rect
                x={OX + rect.x}
                y={OY + rect.z}
                width={item.footprint.w}
                height={item.footprint.d}
                fill={KIND_FILL[item.kind] ?? "#e5e7eb"}
                stroke={isSelected ? "#ea580c" : "#111827"}
                strokeWidth={isSelected ? 0.055 : 0.03}
              >
                <title>{`${item.name} — ${item.footprint.w.toFixed(2)} × ${item.footprint.d.toFixed(2)} m. ${item.sizeSource}`}</title>
              </rect>
              <line
                x1={OX + item.centre.x + front.x * frontLen * 0.72}
                y1={OY + item.centre.z + front.z * frontLen * 0.72}
                x2={OX + item.centre.x + front.x * frontLen}
                y2={OY + item.centre.z + front.z * frontLen}
                stroke="#111827"
                strokeWidth={0.035}
              />
              <text
                x={OX + item.centre.x}
                y={OY + item.centre.z + 0.06}
                fontSize={Math.min(0.16, (item.footprint.w * 0.92) / (label.length * 0.62))}
                fontWeight={600}
                textAnchor="middle"
                fill="#111827"
                style={{ pointerEvents: "none" }}
              >
                {label}
              </text>
            </g>
          );
        })}
        {/* dimensions */}
        <text x={OX + W / 2} y={OY + D + 0.48} fontSize={0.2} textAnchor="middle" fill="#374151">
          {`${W.toFixed(1)} m`}
        </text>
        <text
          x={OX + W + 0.27}
          y={OY + D / 2}
          fontSize={0.2}
          textAnchor="middle"
          fill="#374151"
          transform={`rotate(-90 ${OX + W + 0.27} ${OY + D / 2})`}
        >
          {`${D.toFixed(1)} m`}
        </text>
        <text
          x={OX - 0.16}
          y={OY + D / 2}
          fontSize={0.17}
          textAnchor="middle"
          fill="#6b7280"
          transform={`rotate(-90 ${OX - 0.16} ${OY + D / 2})`}
        >
          head wall
        </text>
      </svg>

      <fieldset aria-label="Move selected item" style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginTop: 8, border: "none", margin: 0, padding: 0 }}>
        <Typography.Text>
          {selected !== undefined ? `Selected: ${selected.name}` : "Select an item on the plan to move it"}
        </Typography.Text>
        <Button aria-label="Move selected item left" disabled={selected === undefined || busy} onClick={() => moveSelected(-0.1, 0)}>
          ← Left
        </Button>
        <Button aria-label="Move selected item right" disabled={selected === undefined || busy} onClick={() => moveSelected(0.1, 0)}>
          Right →
        </Button>
        <Button aria-label="Move selected item up" disabled={selected === undefined || busy} onClick={() => moveSelected(0, -0.1)}>
          ↑ Up
        </Button>
        <Button aria-label="Move selected item down" disabled={selected === undefined || busy} onClick={() => moveSelected(0, 0.1)}>
          Down ↓
        </Button>
        <Button aria-label="Turn selected item 90 degrees" disabled={selected === undefined || busy} onClick={() => void turnSelected()}>
          Turn 90°
        </Button>
        <Typography.Text type="secondary">Keyboard: Tab to an item, arrows move, R turns.</Typography.Text>
      </fieldset>

      <div style={{ marginTop: 10 }}>
        <Typography.Text strong>What is in the plan</Typography.Text>
        <ul style={{ margin: "4px 0", paddingLeft: 18 }}>
          {plan.items.map((item) => (
            <li key={item.itemId}>
              <Typography.Text>
                {`${item.name} — ${item.footprint.w.toFixed(2)} × ${item.footprint.d.toFixed(2)} m`}
              </Typography.Text>{" "}
              <Typography.Text type="secondary">{item.sizeSource}</Typography.Text>
              {item.moved ? <Tag>You moved this</Tag> : null}
            </li>
          ))}
          {plan.room.wallFixtures.map((fixture) => (
            <li key={`fixture-${fixture.name}`}>
              <Typography.Text>{`${fixture.name} (wall fixture)`}</Typography.Text>
            </li>
          ))}
        </ul>
      </div>

      {suggestionParam !== undefined ? (
        <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <Typography.Text strong>Patient support not named in your case</Typography.Text>
          <Select
            aria-label="Patient support suggestion"
            placeholder="Choose where the patient rests"
            style={{ minWidth: 220 }}
            value={typeof suggestionParam.value === "string" ? suggestionParam.value : null}
            options={SUPPORT_OPTIONS}
            onChange={(value: string) => onSuggest(value)}
          />
          {suggestionParam.pick?.source === "ai" ? <Tag>AI suggestion</Tag> : null}
          {suggestionParam.pick?.source === "person" ? <Tag>You set this</Tag> : null}
          <Typography.Text type="secondary">A suggestion for your review — the planner invents nothing.</Typography.Text>
        </div>
      ) : null}

      {(
        [
          ["no-space", "No room for these"],
          ["missing", "Not in the plan — information missing"],
        ] as const
      ).map(([status, heading]) => {
        const entries = plan.contents.filter((c) => c.status === status);
        return entries.length > 0 ? (
          <div key={status} style={{ marginTop: 10 }}>
            <Typography.Text strong>{heading}</Typography.Text>
            <ul aria-label={heading} style={{ margin: "4px 0", paddingLeft: 18 }}>
              {entries.map((entry) => (
                <li key={entry.itemId}>
                  <Typography.Text>{status === "no-space" ? entry.name : `${entry.name}: ${entry.note}`}</Typography.Text>
                </li>
              ))}
            </ul>
          </div>
        ) : null;
      })}

      <div style={{ marginTop: 10 }}>
        <Typography.Text strong>The learner must</Typography.Text>
        {plan.learnerActions.length > 0 ? (
          <ul style={{ margin: "4px 0", paddingLeft: 18 }}>
            {plan.learnerActions.map((action) => (
              <li key={action}>
                <Typography.Text>{action}</Typography.Text>
              </li>
            ))}
          </ul>
        ) : (
          <Typography.Text type="secondary"> Your case does not name what the learner must do.</Typography.Text>
        )}
      </div>

      <details style={{ marginTop: 10 }}>
        <summary>
          <Typography.Text strong>Where the working-space numbers come from</Typography.Text>
        </summary>
        <table style={{ borderCollapse: "collapse", marginTop: 8, fontSize: 13 }}>
          <thead>
            <tr>
              <th style={{ textAlign: "left", padding: "4px 8px" }}>Space</th>
              <th style={{ textAlign: "left", padding: "4px 8px" }}>Figure</th>
              <th style={{ textAlign: "left", padding: "4px 8px" }}>Source</th>
              <th style={{ textAlign: "left", padding: "4px 8px" }}>What it means</th>
            </tr>
          </thead>
          <tbody>
            {serverPlan.workingSpaceTable.map((row) => (
              <tr key={row.id}>
                <td style={{ padding: "4px 8px", verticalAlign: "top" }}>{row.space}</td>
                <td style={{ padding: "4px 8px", verticalAlign: "top", whiteSpace: "nowrap" }}>{row.metres}</td>
                <td style={{ padding: "4px 8px", verticalAlign: "top" }}>
                  {row.assumption ? (
                    <Tag>Our assumption</Tag>
                  ) : (
                    <a href={row.sourceUrl} target="_blank" rel="noreferrer">
                      {row.sourceName}
                    </a>
                  )}
                </td>
                <td style={{ padding: "4px 8px", verticalAlign: "top" }}>{row.quote}</td>
              </tr>
            ))}
            {serverPlan.roomAreaTable
              .filter((row) => row.roomType === serverPlan.roomType)
              .map((row) => (
                <tr key={row.id}>
                  <td style={{ padding: "4px 8px", verticalAlign: "top" }}>{`Smallest ${row.label}`}</td>
                  <td style={{ padding: "4px 8px", verticalAlign: "top", whiteSpace: "nowrap" }}>{row.metres}</td>
                  <td style={{ padding: "4px 8px", verticalAlign: "top" }}>
                    {row.assumption ? (
                      <Tag>Our assumption</Tag>
                    ) : (
                      <a href={row.sourceUrl} target="_blank" rel="noreferrer">
                        {row.sourceName}
                      </a>
                    )}
                  </td>
                  <td style={{ padding: "4px 8px", verticalAlign: "top" }}>{row.quote}</td>
                </tr>
              ))}
          </tbody>
        </table>
        <Typography.Text type="secondary">
          Blue outlines use a published figure; grey outlines are marked “our assumption” in the table.
        </Typography.Text>
      </details>
    </div>
  );
}
