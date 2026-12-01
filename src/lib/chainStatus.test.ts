import { describe, expect, it } from "vitest";
import { unreadableNewerFormatSeq } from "./chainStatus";
import { proofEvents, watchEvidence } from "../dev/fixtures/defaults";

describe("unreadableNewerFormatSeq", () => {
  it("names the seq when a newer line could not be read", () => {
    expect(
      unreadableNewerFormatSeq({
        ok: false,
        total: 7,
        brokenAtSeq: 7,
        tornTail: false,
        newerSchemaAtSeq: 7,
      }),
    ).toBe(7);
  });

  it("stays quiet when the newer lines verified, or the break is elsewhere", () => {
    expect(
      unreadableNewerFormatSeq({ ok: true, total: 8, tornTail: false, newerSchemaAtSeq: 7 }),
    ).toBeNull();
    expect(
      unreadableNewerFormatSeq({
        ok: false,
        total: 9,
        brokenAtSeq: 9,
        tornTail: false,
        newerSchemaAtSeq: 7,
      }),
    ).toBeNull();
    expect(
      unreadableNewerFormatSeq({ ok: false, total: 3, brokenAtSeq: 3, tornTail: false }),
    ).toBeNull();
    expect(unreadableNewerFormatSeq(null)).toBeNull();
  });
});

describe("ProofEvent.schemaVersion in fixtures", () => {
  it("covers both line formats: declared (2) and absent (1)", () => {
    expect(proofEvents.length).toBeGreaterThan(0);
    expect(proofEvents.every((e) => e.schemaVersion === 2)).toBe(true);
    expect(watchEvidence.some((e) => e.schemaVersion === undefined)).toBe(true);
  });
});
