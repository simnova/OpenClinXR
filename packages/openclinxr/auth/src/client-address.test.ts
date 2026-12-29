import { resolveClientAddressFromForwardedFor } from "@openclinxr/auth";
import { describe, expect, it } from "vitest";

// HOST1: one shared forwarded-address rule for the wrong-try limits. Locally
// the first entry is the key; hosted, only the last entry (the one the front
// end itself added) counts, so an invented first entry cannot rotate the key.

describe("resolveClientAddressFromForwardedFor", () => {
  it("locally keeps the first entry as the key", () => {
    expect(resolveClientAddressFromForwardedFor("203.0.113.7, 198.51.100.9", false)).toBe("203.0.113.7");
    expect(resolveClientAddressFromForwardedFor("203.0.113.7", false)).toBe("203.0.113.7");
  });

  it("hosted ignores invented earlier entries and uses the last one", () => {
    expect(resolveClientAddressFromForwardedFor("203.0.113.7, 198.51.100.9", true)).toBe("198.51.100.9");
    expect(resolveClientAddressFromForwardedFor("1.1.1.1, 2.2.2.2, 198.51.100.9", true)).toBe("198.51.100.9");
  });

  it("hosted drops the port the front end writes after the address", () => {
    expect(resolveClientAddressFromForwardedFor("203.0.113.7, 198.51.100.9:54321", true)).toBe("198.51.100.9");
    expect(resolveClientAddressFromForwardedFor("[2001:db8::7]:443", true)).toBe("2001:db8::7");
    expect(resolveClientAddressFromForwardedFor("2001:db8::7", true)).toBe("2001:db8::7");
  });

  it("returns undefined for a missing or empty chain in both modes", () => {
    expect(resolveClientAddressFromForwardedFor(undefined, false)).toBeUndefined();
    expect(resolveClientAddressFromForwardedFor(null, true)).toBeUndefined();
    expect(resolveClientAddressFromForwardedFor("", true)).toBeUndefined();
    expect(resolveClientAddressFromForwardedFor(" , ,", false)).toBeUndefined();
  });
});
