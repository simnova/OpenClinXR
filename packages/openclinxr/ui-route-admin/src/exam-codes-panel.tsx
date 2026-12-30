import { useCallback, useEffect, useState } from "react";
import type { ReactElement } from "react";

/**
 * Exam codes panel (SIGN3): faculty choose the exam form, make one code per
 * learner label, copy each code once, watch its state and withdraw codes.
 * The plain code is shown only in the "made" list right after creation;
 * the list endpoint never returns it. Faculty sign-in itself is SIGN4's
 * ground: `getAccessToken` is where its token will be supplied.
 */

export type ExamCodePublicRecord = {
  codeId: string;
  examFormId: string;
  learnerLabel: string;
  validFrom: string;
  validUntil: string;
  state: string;
};

export type ExamCodesPanelProps = {
  baseUrl: string;
  fetchFn?: typeof fetch;
  getAccessToken?: () => string | undefined | Promise<string | undefined>;
};

type CreatedCode = { learnerLabel: string; code: string };

export function ExamCodesPanel({ baseUrl, fetchFn, getAccessToken }: ExamCodesPanelProps): ReactElement {
  const fetcher = fetchFn ?? fetch;
  const base = baseUrl.replace(/\/$/, "");
  const [examFormId, setExamFormId] = useState("form_openclinxr_pilot_001");
  const [labelsText, setLabelsText] = useState("");
  const [windowHours, setWindowHours] = useState("24");
  const [codes, setCodes] = useState<ExamCodePublicRecord[]>([]);
  const [created, setCreated] = useState<CreatedCode[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const authHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const token = getAccessToken ? await getAccessToken() : undefined;
    return token ? { authorization: `Bearer ${token}` } : {};
  }, [getAccessToken]);

  const load = useCallback(async (): Promise<void> => {
    try {
      const response = await fetcher(`${base}/exam-codes`, { headers: await authHeaders() });
      if (!response.ok) {
        setError("Exam codes could not be loaded.");
        return;
      }
      const body = (await response.json()) as { examCodes?: ExamCodePublicRecord[] };
      setCodes(Array.isArray(body.examCodes) ? body.examCodes : []);
      setError("");
    } catch {
      setError("Exam codes could not be loaded.");
    }
  }, [base, fetcher, authHeaders]);

  useEffect(() => {
    void load();
  }, [load]);

  const makeCodes = async (): Promise<void> => {
    const labels = labelsText.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
    const hours = Number(windowHours);
    if (labels.length === 0 || examFormId.trim().length === 0 || !Number.isFinite(hours) || hours <= 0) {
      setError("Choose an exam, add at least one label, and give a window in hours.");
      return;
    }
    setBusy(true);
    setError("");
    const made: CreatedCode[] = [];
    try {
      for (const learnerLabel of labels) {
        const response = await fetcher(`${base}/exam-codes`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(await authHeaders()) },
          body: JSON.stringify({ examFormId: examFormId.trim(), learnerLabel, windowHours: hours }),
        });
        if (!response.ok) {
          setError("A code could not be made. Check the exam and window, then try again.");
          break;
        }
        const body = (await response.json()) as { code?: unknown; learnerLabel?: unknown };
        if (typeof body.code === "string") {
          made.push({ learnerLabel: typeof body.learnerLabel === "string" ? body.learnerLabel : learnerLabel, code: body.code });
        }
      }
    } catch {
      setError("A code could not be made. Check the connection, then try again.");
    } finally {
      setBusy(false);
      if (made.length > 0) {
        setCreated(made);
      }
      await load();
    }
  };

  const withdraw = async (record: ExamCodePublicRecord): Promise<void> => {
    try {
      const response = await fetcher(`${base}/exam-codes/${encodeURIComponent(record.codeId)}/withdraw`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(await authHeaders()) },
        body: "{}",
      });
      if (!response.ok) {
        setError("That code could not be withdrawn.");
      }
    } catch {
      setError("That code could not be withdrawn.");
    }
    await load();
  };

  const copyCode = async (code: string): Promise<void> => {
    const clipboard = globalThis.navigator?.clipboard;
    if (!clipboard) {
      // No clipboard API at all (page not served over https): say so, and the
      // code stays visible to copy by hand.
      setError("Clipboard unavailable — copy the code by hand.");
      return;
    }
    try {
      await clipboard.writeText(code);
    } catch {
      // The write rejects asynchronously (permission/focus): tell the
      // faculty, and the code stays visible to copy by hand.
      setError("Clipboard unavailable — copy the code by hand.");
    }
  };

  return (
    <section aria-label="Exam codes">
      <h2>Exam codes</h2>
      <p>Do not use a full name as the label — use a short seat or desk label.</p>
      <div>
        <label htmlFor="exam-code-form-id">Exam form ID</label>
        <input
          id="exam-code-form-id"
          value={examFormId}
          onChange={(event) => setExamFormId(event.target.value)}
        />
      </div>
      <div>
        <label htmlFor="exam-code-labels">Learner labels (one per line)</label>
        <textarea
          id="exam-code-labels"
          value={labelsText}
          onChange={(event) => setLabelsText(event.target.value)}
          rows={4}
        />
      </div>
      <div>
        <label htmlFor="exam-code-window">Window (hours)</label>
        <input
          id="exam-code-window"
          inputMode="numeric"
          value={windowHours}
          onChange={(event) => setWindowHours(event.target.value)}
        />
      </div>
      <button type="button" disabled={busy} onClick={() => void makeCodes()}>
        Make codes
      </button>
      {error.length > 0 ? <p role="alert">{error}</p> : null}
      {created.length > 0 ? (
        <div>
          <h3>New codes — copy them now, they are shown once</h3>
          <ul>
            {created.map((entry) => (
              <li key={entry.code}>
                <span>{entry.learnerLabel}</span>{" "}
                <span>{entry.code}</span>{" "}
                <button type="button" onClick={() => void copyCode(entry.code)}>
                  Copy {entry.learnerLabel}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <table>
        <thead>
          <tr>
            <th>Label</th>
            <th>Exam</th>
            <th>Window</th>
            <th>State</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {codes.map((record) => (
            <tr key={record.codeId}>
              <td>{record.learnerLabel}</td>
              <td>{record.examFormId}</td>
              <td>
                {record.validFrom} to {record.validUntil}
              </td>
              <td>{record.state}</td>
              <td>
                {record.state === "withdrawn" ? null : (
                  <button type="button" aria-label={`Withdraw code for ${record.learnerLabel}`} onClick={() => void withdraw(record)}>
                    Withdraw
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
