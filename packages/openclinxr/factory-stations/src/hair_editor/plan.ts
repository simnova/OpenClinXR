/** Pure Hair Editor planner: heuristic propose from the target read. No Blender, no network, no LLM. */
import { clampParam, COLOR_KEYS, FAMILIES, HAIR_RANGES } from "@factory-stations-lib/hair-editor-plan";

export type TargetRead = Record<string, unknown>;

function midpoint(name: string): number {
  const range = HAIR_RANGES[name]!;
  return (range.min + range.max) / 2;
}

const COLOR_PRESETS: Record<string, { color1: number[]; color2: number[]; darken_root: number }> = {
  dark_brown: { color1: [0.117, 0.093, 0.047, 1], color2: [0.031, 0.016, 0.004, 1], darken_root: 0.5 },
  black: { color1: [0.117, 0.093, 0.047, 1], color2: [0.031, 0.016, 0.004, 1], darken_root: 0.5 },
  blonde: { color1: [0.45, 0.32, 0.12, 1], color2: [0.62, 0.48, 0.18, 1], darken_root: 0.25 },
  gray: { color1: [0.45, 0.45, 0.45, 1], color2: [0.45, 0.45, 0.45, 1], darken_root: 0.2 },
};

export function proposeFromTargetRead(read: TargetRead): Record<string, number | number[]> {
  const params: Record<string, number | number[]> = {};
  for (const key of Object.keys(HAIR_RANGES)) params[key] = midpoint(key);
  const lengthClass = String(read["length_class"] ?? "");
  const curlClass = String(read["curl_class"] ?? "");
  const densityClass = String(read["density_class"] ?? "");
  const volumeClass = String(read["volume_class"] ?? "");
  const colorName = String(read["color_name"] ?? "");

  if (lengthClass === "buzz" || lengthClass === "short") {
    params["length"] = 0.8;
    params["density"] = 0.55;
  } else if (lengthClass === "ear" || lengthClass === "jaw") {
    params["length"] = 1.6;
  } else if (lengthClass === "shoulder") {
    params["length"] = 3.5;
  } else if (lengthClass === "midback" || lengthClass === "waist") {
    params["length"] = 6.0;
  }

  if (curlClass === "straight") {
    params["curl"] = 0.06;
    params["curl_frequency"] = 1;
    params["frizz"] = 0.12;
  } else if (curlClass === "wave") {
    params["curl"] = 0.25;
    params["curl_frequency"] = 4;
    params["roll"] = 0.2;
  } else if (curlClass === "curl") {
    params["curl"] = 0.55;
    params["curl_frequency"] = 9;
    params["clump"] = 0.45;
  } else if (curlClass === "coil") {
    params["curl"] = 0.85;
    params["curl_frequency"] = 14;
    params["clump"] = 0.65;
    params["clump_distance"] = 0.006;
  }

  if (densityClass === "sparse") params["density"] = 0.35;
  else if (densityClass === "thick") params["density"] = 0.75;

  if (volumeClass === "flat") {
    params["noise"] = 0.1;
    params["frizz"] = 0.08;
  } else if (volumeClass === "huge") {
    params["noise"] = 0.45;
    params["frizz"] = 0.35;
  }

  const preset = COLOR_PRESETS[colorName] ?? COLOR_PRESETS["dark_brown"]!;
  params["color1"] = [...preset.color1];
  params["color2"] = [...preset.color2];
  params["darken_root"] = preset.darken_root;

  const family = "short";
  for (const key of Object.keys(params)) {
    if ((COLOR_KEYS as readonly string[]).includes(key)) continue;
    params[key] = clampParam(key, params[key], family) as number;
  }
  return params;
}

export type CatalogValue = {
  actorId: string;
  family: string;
  hairAsset: string;
  targetReadJson: string;
  round: number;
};

function slotFor(family: string): string {
  if (family === "fur") return "fur_assets";
  if (family === "facial") return "facial_assets";
  if (family === "eyebrow") return "eyebrow_assets";
  return "hair_assets";
}

export function planHairEditor(catalogValue: CatalogValue): Record<string, unknown> {
  let targetRead: TargetRead;
  try {
    targetRead = JSON.parse(catalogValue.targetReadJson) as TargetRead;
  } catch {
    return { round: catalogValue.round, status: "issues", issues: ["targetReadJson is not valid JSON"] };
  }
  if (!(FAMILIES as readonly string[]).includes(catalogValue.family)) {
    return { round: catalogValue.round, status: "issues", issues: [`unknown family ${catalogValue.family}`] };
  }
  if (catalogValue.round === 0) {
    const params = proposeFromTargetRead(targetRead);
    return {
      round: 0,
      status: "propose",
      target_read: targetRead,
      apply: {
        systems: [
          { slot: slotFor(catalogValue.family), family: catalogValue.family, hair_asset: catalogValue.hairAsset, confidence: 1 },
        ],
      },
      params,
      deltas: {},
      critic: null,
      stop: false,
      stop_reason: null,
    };
  }
  return { round: catalogValue.round, status: "issues", issues: [`round ${catalogValue.round} requires critic input`] };
}
