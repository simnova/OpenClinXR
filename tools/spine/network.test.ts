import { describe, expect, it } from "vitest";
import { scanWithRetry, unreachableReason } from "./network.js";

const quick = { waitsMs: [0, 0] };
const reached = (text: string) => unreachableReason(text);

describe("scanWithRetry", () => {
  it("names a network failure after three tries as not checked, never as a finding", async () => {
    let tries = 0;
    const scan = async () => {
      tries += 1;
      return '{ "ok": false, "error": "net/http: TLS handshake timeout" }';
    };
    await expect(scanWithRetry("snyk code test", scan, reached, quick)).rejects.toThrow(/^NOT CHECKED: snyk code test .*3 tries.*TLS handshake timeout/);
    expect(tries).toBe(3);
  });

  it("returns the first scan that ran, after a network failure", async () => {
    const answers = ["connect ECONNRESET 1.2.3.4:443", "1 high finding"];
    let tries = 0;
    await expect(scanWithRetry("scan", async () => answers[tries++] ?? "", reached, quick)).resolves.toBe("1 high finding");
    expect(tries).toBe(2);
  });

  it("does not repeat a scan that ran and found something", async () => {
    let tries = 0;
    await scanWithRetry("scan", async () => { tries += 1; return "1 high finding"; }, reached, quick);
    expect(tries).toBe(1);
  });

  it("repeats a scan that timed out, and passes any other error on at once", async () => {
    let tries = 0;
    const slow = async (): Promise<string> => { tries += 1; throw new Error("timed out after 5ms: snyk test"); };
    await expect(scanWithRetry("scan", slow, reached, quick)).rejects.toThrow("NOT CHECKED");
    expect(tries).toBe(3);
    tries = 0;
    const broken = async (): Promise<string> => { tries += 1; throw new Error("snyk is not installed"); };
    await expect(scanWithRetry("scan", broken, reached, quick)).rejects.toThrow("snyk is not installed");
    expect(tries).toBe(1);
  });

  it("stops trying once the time allowed is used up", async () => {
    let tries = 0;
    const scan = async () => { tries += 1; return "ETIMEDOUT"; };
    await expect(scanWithRetry("scan", scan, reached, { waitsMs: [0, 0], giveUpAfterMs: -1 })).rejects.toThrow("1 tries");
    expect(tries).toBe(1);
  });
});
