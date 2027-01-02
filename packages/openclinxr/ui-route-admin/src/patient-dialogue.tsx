import type { Scenario } from "@openclinxr/shared-schemas";
import { Button, Input, Typography } from "antd";

type Dialogue = NonNullable<Scenario["dialogue"]>;
type Seed = Dialogue["seeds"][number];

export function PatientDialogue({ patientId, value = { seeds: [] }, onChange }: {
  patientId: string;
  value: Dialogue | undefined;
  onChange: (dialogue: Dialogue) => void;
}) {
  const { seeds, utteranceFallback } = value;
  function replace(seed: Seed, patch: Partial<Seed>) {
    onChange({ ...value, seeds: seeds.map(row => row === seed ? { ...row, ...patch } : row) });
  }
  function add() {
    let index = 1;
    while (seeds.some(row => row.seedId === `patient_reply_${index}`)) index++;
    const seedId = `patient_reply_${index}`;
    onChange({ ...value, seeds: [...seeds, {
      actorId: patientId, seedId, expectedTraceTags: [seedId],
      safetyExpectation: "responds_from_visible_facts", utterancePhrases: [], caption: "",
    }] });
  }
  return (
    <section aria-label="Patient dialogue">
      <Typography.Title level={4}>Patient dialogue</Typography.Title>
      <Typography.Paragraph type="secondary">
        Write only what the learner may hear. Enter one question per line for each reply.
        Faculty history stays private.
      </Typography.Paragraph>
      {seeds.filter(seed => seed.actorId === patientId).map((seed, index) => (
        <fieldset key={seed.seedId}>
          <legend>Reply {index + 1}</legend>
          <label className="new-case-label" htmlFor={`questions-${index}`}>Learner questions</label>
          <Input.TextArea id={`questions-${index}`} value={seed.utterancePhrases.join("\n")}
            onChange={event => replace(seed, { utterancePhrases: event.target.value.split("\n") })} />
          <label className="new-case-label" htmlFor={`reply-${index}`}>Patient reply</label>
          <Input.TextArea id={`reply-${index}`} value={seed.caption}
            onChange={event => replace(seed, { caption: event.target.value })} />
          <Button onClick={() => onChange({ ...value, seeds: seeds.filter(row => row !== seed) })}>
            Remove reply {index + 1}
          </Button>
        </fieldset>
      ))}
      <Button onClick={add}>Add patient reply</Button>
      <label className="new-case-label" htmlFor="miss-caption">Caption when no question matches</label>
      <Input id="miss-caption" placeholder="Leave blank for the room default" value={utteranceFallback?.line ?? ""}
        onChange={event => onChange({ ...value, utteranceFallback: { ...utteranceFallback, line: event.target.value } })} />
    </section>
  );
}
