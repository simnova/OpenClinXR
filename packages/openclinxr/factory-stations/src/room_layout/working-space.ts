/**
 * LAY1: the one working-space table for the room-layout step.
 *
 * Every row is a figure the planner relies on, with its source. Rows with a
 * published source carry the source name, its link and the quoted figure's
 * meaning in plain words. A row with no published source found is marked
 * "our assumption" — the planner still uses the figure, and the recipe page
 * shows that marking, so nobody mistakes our number for a standard.
 *
 * Sources were fetched 2026-12-26:
 * - ADA Standards (U.S. Access Board), single-page edition.
 * - Australasian Health Facility Guidelines (AHIA) Room Data Sheets.
 */

/** One row of the working-space table: a figure, where it came from, what it means. */
export type WorkingSpaceSourceRow = {
  id: string;
  /** Plain label for the space this figure sizes. */
  space: string;
  /** The figure itself, in plain words with units. */
  metres: string;
  /** Source name, or "Our assumption". */
  sourceName: string;
  /** Published source link; empty for our-assumption rows. */
  sourceUrl: string;
  /** The quoted figure's meaning (the source's own words where quoted). */
  quote: string;
  assumption: boolean;
};

const ADA_403_5_1_URL = "https://www.access-board.gov/ada/#ada-403_5_1";
const ADA_305_3_URL = "https://www.access-board.gov/ada/#ada-305_3";
const ADA_304_3_1_URL = "https://www.access-board.gov/ada/#ada-304_3_1";
const ADA_404_2_4_1_URL = "https://www.access-board.gov/ada/#ada-404_2_4_1";
const AUS_1BR_PDF =
  "https://healthfacilityguidelines.com.au/sites/default/files/RDS_1BR-IN1_7.pdf";
const AUS_CONS_PDF =
  "https://healthfacilityguidelines.com.au/sites/default/files/RDS_CONS_6_ICS.pdf";
const AUS_ED_PDF =
  "https://healthfacilityguidelines.com.au/sites/default/files/RDS_PTB-E-NAC_7.pdf";

export const WORKING_SPACE_TABLE: readonly WorkingSpaceSourceRow[] = [
  {
    id: "bed-side-access",
    space: "Clear space on each long side of the bed",
    metres: "1.10 m on both sides",
    sourceName: "Australasian Health Facility Guidelines (AHIA), 1 Bed Room data sheet, revision 7",
    sourceUrl: AUS_1BR_PDF,
    quote:
      "“Clearances for use of mobile patient lifting equipment must be considered on both sides of the patient bed. It is recommended that a minimum of 1100mm clear is provided to both sides of the patient bed.” — staff and lifting equipment must be able to work along both long sides of the bed, so the plan keeps 1.10 m clear on each side.",
    assumption: false,
  },
  {
    id: "trolley-side-access",
    space: "Clear space on each long side of a trolley, stretcher or exam table",
    metres: "1.10 m on both sides",
    sourceName: "Our assumption",
    sourceUrl: "",
    quote:
      "Our assumption: we apply the same 1.10 m both-sides figure that the Australian guidelines write for a patient bed (row above) to a trolley, stretcher or exam table. No source for these was found.",
    assumption: true,
  },
  {
    id: "foot-clear",
    space: "Clear space at the foot of the bed or trolley",
    metres: "0.92 m",
    sourceName: "ADA Standards (U.S. Access Board), 403.5.1 Clear Width",
    sourceUrl: ADA_403_5_1_URL,
    quote:
      "“The clear width of walking surfaces shall be 36 inches (915 mm) minimum.” — a walking route needs at least 0.915 m; we use that figure as the clear depth past the foot of the bed.",
    assumption: false,
  },
  {
    id: "clear-floor-front",
    space: "Clear floor space in front of a chair or a piece of floor equipment",
    metres: "0.76 m × 1.22 m",
    sourceName: "ADA Standards (U.S. Access Board), 305.3 Size",
    sourceUrl: ADA_305_3_URL,
    quote:
      "“The clear floor or ground space shall be 30 inches (760 mm) minimum by 48 inches (1220 mm) minimum.” — the clear floor space a wheelchair user needs to approach and use something; we require it in front of a seated person and in front of floor equipment.",
    assumption: false,
  },
  {
    id: "turning-space",
    space: "Wheelchair turning space, kept clear inside the door",
    metres: "1.525 m diameter",
    sourceName: "ADA Standards (U.S. Access Board), 304.3.1 Circular Space and 304.4 Door Swing",
    sourceUrl: ADA_304_3_1_URL,
    quote:
      "“The turning space shall be a space of 60 inches (1525 mm) diameter minimum.” and “Doors shall be permitted to swing into turning spaces.” — the plan keeps a 1.525 m turning circle clear at the door; the door may swing into it.",
    assumption: false,
  },
  {
    id: "door-manoeuvre",
    space: "Clear space inside the door, to open it and get through",
    metres: "1.525 m deep, door width + 0.455 m wide",
    sourceName: "ADA Standards (U.S. Access Board), 404.2.4.1 maneuvering clearances (front approach, pull side)",
    sourceUrl: ADA_404_2_4_1_URL,
    quote:
      "Front approach, pull side: 60 inches (1525 mm) minimum perpendicular to the doorway and 18 inches (455 mm) minimum beyond the latch side. — the plan keeps this rectangle clear of furniture just inside the door. (The ADA exception for hospital patient-room entry doors covers only the latch-side extension; we keep the full rectangle.)",
    assumption: false,
  },
  {
    id: "learner-path",
    space: "Learner path: door to bedside, kept walkable",
    metres: "0.92 m wide route",
    sourceName: "ADA Standards (U.S. Access Board), 403.5.1 Clear Width",
    sourceUrl: ADA_403_5_1_URL,
    quote:
      "“The clear width of walking surfaces shall be 36 inches (915 mm) minimum.” — the route from the door to where the learner stands or sits must stay at least this wide; the plan checks a route of that width exists.",
    assumption: false,
  },
  {
    id: "door-width",
    space: "Door opening width",
    metres: "0.90 m",
    sourceName: "Australasian Health Facility Guidelines (AHIA), Consult Room data sheet",
    sourceUrl: AUS_CONS_PDF,
    quote:
      "The consult room door is listed as “hinged, 1 leaf, 900 clear opening” — the plan uses a 0.90 m door leaf.",
    assumption: false,
  },
  {
    id: "standing-footprint",
    space: "Standing footprint of a person (and of the learner)",
    metres: "0.44 m × 0.44 m",
    sourceName: "Our assumption",
    sourceUrl: "",
    quote:
      "Our assumption: a standing person is planned as a 0.44 m square (0.22 m radius), following the staging solver's capsule radius in tools/openclinxr/staging-solver/layout-search.ts. No published figure was found. When a built person's GLB is on disk, its measured bounds replace this square.",
    assumption: true,
  },
  {
    id: "standing-spacing",
    space: "Gap between two standing people",
    metres: "0.45 m between centres",
    sourceName: "Our assumption",
    sourceUrl: "",
    quote:
      "Our assumption: two standing people keep at least 0.45 m between their centres, following the staging solver's capsule clearance in tools/openclinxr/staging-solver/layout-search.ts. No published figure was found.",
    assumption: true,
  },
  {
    id: "chair-side-clear",
    space: "Clear space at the sides of a chair",
    metres: "0.45 m each side",
    sourceName: "Our assumption",
    sourceUrl: "",
    quote:
      "Our assumption: 0.45 m clear at each side of a chair, so someone can sit down and stand up beside it. No published figure for a plain chair was found; the front clear floor space above is the sourced figure.",
    assumption: true,
  },
  {
    id: "equipment-side-clear",
    space: "Clear space at the sides of floor equipment (monitor, cart, pole)",
    metres: "0.30 m each side",
    sourceName: "Our assumption",
    sourceUrl: "",
    quote:
      "Our assumption: 0.30 m clear at each side of floor equipment, so it can be reached and serviced. No published figure was found; the front clear floor space above is the sourced figure.",
    assumption: true,
  },
  {
    id: "head-access",
    space: "Clear space at the head end of the bed",
    metres: "0.45 m",
    sourceName: "Our assumption",
    sourceUrl: "",
    quote:
      "Our assumption: 0.45 m clear at the head end of the bed, for bedding and services. No published figure was found; the services panel along the head wall is planned inside this figure's wall strip.",
    assumption: true,
  },
  {
    id: "wall-fixture-depth",
    space: "Wall services panel depth (bed head wall)",
    metres: "0.25 m",
    sourceName: "Our assumption",
    sourceUrl: "",
    quote:
      "Our assumption: the wall services panel behind the bed head is planned 0.25 m deep. It is a wall fixture drawn on the plan, not floor space.",
    assumption: true,
  },
];

/** Minimum room area per room type, with its source row in the same table's terms. */
export type RoomAreaSourceRow = {
  id: string;
  roomType: string;
  label: string;
  minAreaM2: number;
  metres: string;
  sourceName: string;
  sourceUrl: string;
  quote: string;
  assumption: boolean;
};

export const ROOM_AREA_TABLE: readonly RoomAreaSourceRow[] = [
  {
    id: "consult-min-area",
    roomType: "consult",
    label: "consult / clinic room",
    minAreaM2: 12.0,
    metres: "12.00 m²",
    sourceName: "Australasian Health Facility Guidelines (AHIA), Consult Room data sheet",
    sourceUrl: AUS_CONS_PDF,
    quote:
      "“Briefed Area 12.00 m²” for a consult room occupied by “1 patient; 1-2 visitors; 1-2 staff”. The plan never chooses a consult room smaller than this area.",
    assumption: false,
  },
  {
    id: "ward-min-area",
    roomType: "ward",
    label: "inpatient ward room",
    minAreaM2: 16.5,
    metres: "16.50 m²",
    sourceName: "Australasian Health Facility Guidelines (AHIA), 1 Bed Room data sheet, revision 7",
    sourceUrl: AUS_1BR_PDF,
    quote:
      "“Briefed Area 16.50 m²” for a 1-bed room, with the note that “the ensuite and bedroom should be planned as a unit”. The plan never chooses a ward room smaller than this area.",
    assumption: false,
  },
  {
    id: "ed-bay-min-area",
    roomType: "ed_bay",
    label: "emergency treatment bay",
    minAreaM2: 10.0,
    metres: "10.00 m²",
    sourceName: "Australasian Health Facility Guidelines (AHIA), Patient Bay – Emergency, Non-Acute Treatment data sheet",
    sourceUrl: AUS_ED_PDF,
    quote:
      "“Briefed Area 10.00 m²” for an emergency non-acute treatment bay occupied by “1 patient; 1 visitor; 1-2 staff intermittently”. The plan never chooses an emergency bay smaller than this area.",
    assumption: false,
  },
  {
    id: "home-min-area",
    roomType: "home",
    label: "home room",
    minAreaM2: 12.0,
    metres: "12.00 m²",
    sourceName: "Our assumption",
    sourceUrl: "",
    quote:
      "Our assumption: a home room is planned at consult-room area or larger. No published minimum for a home visit room was found.",
    assumption: true,
  },
  {
    id: "behavioral-min-area",
    sourceName: "Our assumption",
    sourceUrl: "",
    roomType: "behavioral",
    label: "behavioral health room",
    minAreaM2: 12.0,
    metres: "12.00 m²",
    quote:
      "Our assumption: a behavioral health room is planned at consult-room area or larger. No published minimum for this room type was found.",
    assumption: true,
  },
];

/**
 * Standard room sizes the planner may choose, smallest first (width × depth
 * in metres, interior clear floor). The largest size a room type may use is
 * our assumption (each room type's row in the plan says so); the small set
 * itself is a planning choice, not a standard.
 */
export const STANDARD_ROOM_SIZES: readonly { widthM: number; depthM: number }[] = [
  { widthM: 3.0, depthM: 3.0 },
  { widthM: 3.6, depthM: 3.0 },
  { widthM: 3.9, depthM: 3.3 },
  { widthM: 4.2, depthM: 3.6 },
  { widthM: 4.8, depthM: 3.9 },
  { widthM: 5.4, depthM: 4.2 },
  { widthM: 6.0, depthM: 4.8 },
];

/** Largest standard size index per room type (our assumption, named in the plan). */
export const ROOM_TYPE_MAX_STANDARD_INDEX: Readonly<Record<string, number>> = {
  consult: 5,
  ward: 5,
  ed_bay: 5,
  home: 6,
  behavioral: 5,
};

/** Room type for an environment id, by the words the id itself carries. */
export function roomTypeForEnvironment(environmentId: string): string {
  const id = environmentId.toLowerCase();
  if (id.includes("telehealth_home") || id.includes("home_visit")) return "home";
  if (id.includes("behavioral")) return "behavioral";
  if (id.includes("ward") || id.includes("stepdown") || id.includes("surgical")) return "ward";
  if (id.includes("_bay") || id.includes("triage") || id.startsWith("ed_")) return "ed_bay";
  return "consult";
}

export function roomAreaRowFor(roomType: string): RoomAreaSourceRow {
  return ROOM_AREA_TABLE.find((row) => row.roomType === roomType) ?? (ROOM_AREA_TABLE[0] as RoomAreaSourceRow);
}

/** The numeric working-space figures the planner uses, keyed by table row id. */
export const WORKING_SPACE_METRES = {
  bedSideAccessM: 1.1,
  footClearM: 0.915,
  headAccessM: 0.45,
  clearFloorFrontDepthM: 1.22,
  clearFloorFrontSpanM: 0.76,
  chairSideClearM: 0.45,
  equipmentSideClearM: 0.3,
  turningDiameterM: 1.525,
  doorWidthM: 0.9,
  doorLatchBeyondM: 0.455,
  learnerPathM: 0.915,
  standingFootprintM: 0.44,
  standingSpacingM: 0.45,
  wallFixtureDepthM: 0.25,
} as const;
