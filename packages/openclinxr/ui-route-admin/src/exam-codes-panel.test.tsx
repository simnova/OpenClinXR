import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExamCodesPanel } from "@openclinxr/ui-route-admin/exam-codes-panel";

// SIGN3: faculty choose the exam, make codes for a list of labels, copy them
// once, see their state and withdraw them. The API is a recording fake; no
// plain code ever comes back from the list endpoint.

type RecordedCall = { url: string; method: string; body: unknown };

const LISTED = [
  {
    codeId: "code_1",
    examFormId: "form_openclinxr_pilot_001",
    learnerLabel: "Seat 4",
    validFrom: "2026-12-29T09:00:00.000Z",
    validUntil: "2026-12-30T09:00:00.000Z",
    state: "unused",
  },
];

function fakeFetch(calls: RecordedCall[]): typeof fetch {
  return (async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const parsed = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ url: String(url), method, body: parsed });
    const respond = (status: number, body: unknown): Response =>
      ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      }) as unknown as Response;
    if (String(url).endsWith("/exam-codes") && method === "GET") {
      return respond(200, { examCodes: LISTED });
    }
    if (String(url).endsWith("/exam-codes") && method === "POST") {
      return respond(201, {
        code: parsed["learnerLabel"] === "Desk B" ? "3456-7892" : "2345-6789",
        codeId: `code_${String(parsed["learnerLabel"])}`,
        examFormId: parsed["examFormId"],
        learnerLabel: parsed["learnerLabel"],
      });
    }
    if (String(url).includes("/withdraw")) {
      return respond(200, { ...LISTED[0], state: "withdrawn" });
    }
    return respond(404, {});
  }) as unknown as typeof fetch;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ExamCodesPanel", () => {
  it("warns against full-name labels, lists codes without showing them, and withdraws one", async () => {
    const calls: RecordedCall[] = [];
    render(<ExamCodesPanel baseUrl="http://api.test" fetchFn={fakeFetch(calls)} />);

    expect(screen.getByText(/Do not use a full name as the label/u)).toBeTruthy();
    expect(await screen.findByText("Seat 4")).toBeTruthy();
    expect(screen.queryByText("2345-6789")).toBeNull();
    expect(screen.getByText("unused")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Withdraw code for Seat 4"));
    await waitFor(() => {
      expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/exam-codes/code_1/withdraw"))).toBe(true);
    });
  });

  it("makes one code per label line for the chosen exam and shows each code once with a copy button", async () => {
    const calls: RecordedCall[] = [];
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<ExamCodesPanel baseUrl="http://api.test/" fetchFn={fakeFetch(calls)} />);
    await screen.findByText("Seat 4");

    fireEvent.change(screen.getByLabelText(/Learner labels/u), { target: { value: "Desk A\n\nDesk B\n" } });
    fireEvent.click(screen.getByRole("button", { name: "Make codes" }));

    expect(await screen.findByText("2345-6789")).toBeTruthy();
    expect(screen.getByText("3456-7892")).toBeTruthy();
    const posts = calls.filter((call) => call.method === "POST" && call.url.endsWith("/exam-codes"));
    expect(posts.map((call) => (call.body as { learnerLabel: unknown }).learnerLabel)).toEqual(["Desk A", "Desk B"]);
    expect(posts[0]?.body).toMatchObject({ examFormId: "form_openclinxr_pilot_001", windowHours: 24 });

    fireEvent.click(screen.getByRole("button", { name: "Copy Desk A" }));
    expect(writeText).toHaveBeenCalledWith("2345-6789");
    vi.unstubAllGlobals();
  });

  it("tells the faculty the clipboard write failed (and leaks no unhandled rejection) when it rejects", async () => {
    const calls: RecordedCall[] = [];
    const reasons: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      reasons.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    const writeText = vi.fn(async () => {
      throw new Error("clipboard denied");
    });
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      render(<ExamCodesPanel baseUrl="http://api.test/" fetchFn={fakeFetch(calls)} />);
      await screen.findByText("Seat 4");
      fireEvent.change(screen.getByLabelText(/Learner labels/u), { target: { value: "Desk A" } });
      fireEvent.click(screen.getByRole("button", { name: "Make codes" }));
      expect(await screen.findByText("2345-6789")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Copy Desk A" }));
      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith("2345-6789");
      });
      await new Promise((resolve) => setTimeout(resolve, 30));

      expect(screen.getByText("2345-6789")).toBeTruthy();
      expect(await screen.findByText(/Clipboard unavailable/u)).toBeTruthy();
      expect(reasons).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      vi.unstubAllGlobals();
    }
  });

  it("tells the faculty to copy by hand when navigator.clipboard does not exist at all", async () => {
    const calls: RecordedCall[] = [];
    vi.stubGlobal("navigator", {});
    render(<ExamCodesPanel baseUrl="http://api.test/" fetchFn={fakeFetch(calls)} />);
    await screen.findByText("Seat 4");
    fireEvent.change(screen.getByLabelText(/Learner labels/u), { target: { value: "Desk A" } });
    fireEvent.click(screen.getByRole("button", { name: "Make codes" }));
    expect(await screen.findByText("2345-6789")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Copy Desk A" }));
    expect(screen.getByText("2345-6789")).toBeTruthy();
    expect(await screen.findByText(/Clipboard unavailable/u)).toBeTruthy();
  });

  it("sends the faculty token from getAccessToken when one is supplied (SIGN4's hook)", async () => {
    const calls: RecordedCall[] = [];
    const seen: string[] = [];
    const fetcher = (async (url: string, init?: { headers?: Record<string, string> }) => {
      seen.push(init?.headers?.["authorization"] ?? "");
      return fakeFetch(calls)(url, init);
    }) as unknown as typeof fetch;
    render(
      <ExamCodesPanel
        baseUrl="http://api.test"
        fetchFn={fetcher}
        getAccessToken={() => "faculty-token-1"}
      />,
    );
    await screen.findByText("Seat 4");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((entry) => entry === "Bearer faculty-token-1")).toBe(true);
  });
});
