# 0069 — child-patient safety rules enforced in code before any child build opens

- Status: **accepted** (operator-directed 2026-12-27; pediatrician approval of the rules themselves is still required — CH1.R9)
- Date: 2026-12-27
- Deciders: operator direction 2026-12-27 ("child patients are actual clinical targets, standard clinical safety guidelines can be incorporated so that they apply here as well for protection and realism"), card CH1
- Known-good inputs: `tools/openclinxr/asset-pipeline/skin/case-skin/pipeline/plan_from_case.py` (the under-18 refusal that stays), `child_skin.py` (the child's own skin route), AAP "Use of Chaperones for the Pediatric and Adolescent Encounter" (Pediatrics, 2025), AAP "Use of chaperones during the physical examination of the pediatric patient" (Pediatrics, 2011), ASPE Standards of Best Practice (Lewis et al. 2017, doi 10.1186/s41077-017-0043-4). Nothing beyond the citation is claimed about the last three; a pediatrician still has to approve these rules.

## Context

Until this card every build step refused anyone under 18. Child patients
are actual clinical targets, so the safety rules land first, in code, and
later cards open building step by step only for cases that pass them. The
refusal in `plan_from_case.py` is unchanged by this card.

## Decision

One module, `packages/openclinxr/shared-schemas/src/child-safety.ts` —
rules as data (`CHILD_SAFETY_RULES`, CH1.R0–R10) plus one pure check
`childSafetyProblems(scenario)` returning plain sentences with a rule id
and the fix. It lives in shared-schemas because that is the package both
consumers already import (the API and the recipe tool), the same way
`validateScenario` is shared. No new package. A child is any actor under
18 in any role; 17 counts, 18 does not; a missing age on a case that calls
the patient a child is itself a problem.

Wiring, by the card's four call sites:

- **Saving** (`authoring-routes.ts`): problems return as `warnings`;
  the draft still saves so an author can fix it.
- **Approval blocks**: `validateScenario` refuses an approved child case
  with problems; the scenario-proposal approve route returns 409
  `child_safety_blocked`; the GraphQL `submitScenarioReview` refuses an
  APPROVED decision (after the identity bind, so stale/missing identity
  still refuses first). Changes-requested decisions are unaffected.
- **Recipe build blocks** before any heavy step (`server.ts` POST /run):
  a saved case is checked whole; a built-in is checked from its graph
  view, so only actor-derived rules (R0/R1/R3/R4/R5/R8) fire there.
- **First draft**: the recipe AI draft's result is checked the same way
  and not saved when it adds a problem; scenario-proposal create warns (faculty
  patches exist to fix a draft) and its approval blocks. The recipe
  draft's garment filter now refuses adult clothes to any child actor
  under 18 (was under 13), and its system prompt forbids adult makeup,
  adult hair styles and adult skin-photo looks for a child.

Garments (R3/R4): wardrobe data was read first. No `GARMENTS_BY_FILE`
row is a child's garment — every row is an adult library garment — so
the new `childGarment` marking in `garment-table.ts` is false for every
row today (the marking exists; nothing is marked). The one case-layer
token authored for a child, `short_sleeve_exam_tshirt`, is marked in
`CHILD_GARMENT_TOKENS`; a token that names itself a child/pediatric
garment also counts as marked. Coverage is read from the token:
chest/belly need an upper, hips/thighs a lower, a gown alone is never
enough (gown over shorts and a top).

Play time (R2/R6): `detectExamRequest` takes `isChild` from the
addressed actor. A sensitive-exam request (breast/genital/rectal/pelvic
terms with an exam verb, or undressing) is refused before movement
matching; lean-forward and shrug are refused for a child with the
movement named; raise-arms, wave, turn-head, point and deep-breath still
offer. In `encounter-session-routes.ts` a sensitive request about a
child (named or routed) returns the fixed plain answer — that the exam
is not simulated here and would need a chaperone and consent — with no
movement started and no language-model call. The learner sees it as a notice; no
person in the room says it. Asking an adult to undress or examine the
child gets the same notice; a request about the adult's own body does
not. History questions ("did anyone touch your private parts?") are
never refused. Ordinary exams ("listen to the
child's chest", "look in the ears", "press on the belly") match neither
gate.

Admin: the case authoring workbench shows the problems in its existing
validation list, in plain words. No new page.

## Verification

- `packages/openclinxr/shared-schemas/src/child-safety.test.ts` — per
  rule one breaking and one passing case; counterweights: adult case
  zero problems, 17 counts / 18 does not, missing age on a child-called
  case, ordinary exams not refused; approved-child validation refusal.
- `packages/openclinxr/rest/src/exam-request-detection.test.ts` (child
  gate), `child-safety-routes.test.ts` (play-time fixed answer, no
  movement, adult unaffected, clinical-action message),
  `child-safety-approval.test.ts` (proposal + GraphQL approval blocks),
  `authoring-routes.test.ts` (save warnings).
- `tools/openclinxr/recipe-graph/child-safety.test.ts` (build block,
  draft block, garment marking).
- `pnpm spine` green after moving four approval-mechanics tests whose
  fixture was the pediatric built-in (now refused) to adult fixtures;
  shipped child cases themselves are unedited.

## Consequences

- Shipped cases keep playing exactly as today but now report problems:
  `pediatric-asthma` breaks R3 (hips/thighs uncovered), R7 (objectives
  lack explain-to-child and agreement) and R8 (no weight in kg);
  `peds-fever` additionally breaks R0 (age not stated on the card) and
  R3 (no clothes recorded). Later cards must fix the cases or the
  garments, not weaken the rules.
- "look up"/"look down" are allowed movements with no play-time movement
  id yet; no id was invented for them.
- Field homes for the newer authored facts (weight `weight_kg`, history
  giver, safeguarding step, vital ranges) are read from several
  phenotype/actor/clinical/governance spellings and recorded here; a
  schema home for them is later authoring work, not this card.
- Making child bodies, clothes, skin, hair or furniture, and changing
  `plan_from_case.py`, stay out of this card.

## CH2 update (2026-12-27, card CH2)

Child bodies and clothes now build for ages 6-17 (under 6 refuses in the
Anny guide, the materializer and the recipe bake node). The one marked
list is `CHILD_GARMENT_MARKS` in `child-safety.ts`: each row was fitted
new to child bodies (ages 6, 10 and 15, girl and boy each) through the
MakeClothes fit and refit and passed the adult row's bind checks
standing and in the refit check pose; no cached shorts exist, and scrub
pieces are not marked (the materializer fit refuses them on child
bodies). The recipe garment table reads its `childGarment` marking and
range from that list, R3/R4 use it (including the age range), and the
recipe offers a child only marked garments covering the child's age.
Skin stays unavailable for children in the recipe view (body and clothes
buildable, no playable bundle) until the skin card; the under-18 refusal
in `plan_from_case.py` is unchanged. No undressed child is ever rendered:
`child_render_guard.py` refuses any child render whose scene does not
hold visible top, bottoms and shoes covering chest, belly, hips and
thighs.

## CH2b update (2026-12-27, card CH2b)

Owner findings on CH2, applied: (1) a supplied child's case weight now
reaches both bodies by volume — the weight macro is bisected (bounded
0..1) so the closed helper-free mesh volume × 1.0 kg/L at the case
height matches the case weight within 5%, builds the nearest with a
plain warning within 15%, and refuses beyond 15%; an authored weight
macro still wins and adult macros are byte-identical. (2) The marked
list drops `punkduck_female_tight_jeans`, records tested sexes per mark
(classic jeans were tested on the girl bodies in the rebuild too), and
covers ages 6 to under 18 (17.5 is a child
with clothes); `short_sleeve_exam_tshirt` maps to the real tucked
T-shirt instead of claiming its own pass. (3) The render guard accepts
only marked garments, requires their faces around the body at several
heights with no uncovered band, and ignores transparent or faceless
garments; the recipe stills route applies the same rule server-side
from the run/graph and refuses files in run folders it cannot place.
(4) One age classification (`authored_age_classification` in Python,
`caseAgeClassification` in TS) decides child/adult/refuse everywhere:
NaN, null and text ages refuse, 5.99 refuses, 17.5 is a child. Child
hospital gowns are refused in recipe, compile and run (stored picks
included), and an unavailable step stops its downstream at any depth
except body and clothes, which do not need the skin step.

## Limits known on 2026-12-27

- RV1 (2026-12-27): a review decision records the specialty the reviewer
  states when signing, from the fixed `REVIEWER_SPECIALTIES` list in
  shared-schemas, and the clinical step of a case with any actor under 18
  (or a stated age that cannot be read) counts only when that statement is
  "pediatrician". The specialty is a statement by the person signing, not
  proof of their specialty. CH1.R9 still also checks that the case names a
  pediatrician among its required reviewers. Decisions stored before RV1
  show "specialty not stated", and a child case approved on one is not
  approved until the clinical step is signed again.
- A shipped (not saved) case is checked before a recipe build on age,
  caregiver, clothes, own sources and weight only, because the recipe view
  holds no objectives or reviewers. Approval checks every rule.
- A sensitive request said to nobody in particular, or to an adult without
  "you" or "your", is taken as about the child.
