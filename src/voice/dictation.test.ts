import { describe, expect, it } from "vitest";
import { draftWithDictation } from "./dictation";

describe("draftWithDictation", () => {
  it("starts an empty prompt with what was heard", () => {
    expect(draftWithDictation("", "  fix the retry test ")).toBe("fix the retry test");
  });
  it("adds to what is written, one space apart", () => {
    expect(draftWithDictation("Fix the test", "and run it")).toBe("Fix the test and run it");
    expect(draftWithDictation("Fix the test  ", "and run it")).toBe("Fix the test and run it");
  });
  it("keeps a line break the human left at the end", () => {
    expect(draftWithDictation("First:\n", "the retry path")).toBe("First:\nthe retry path");
  });
  it("leaves the prompt alone when nothing was heard", () => {
    expect(draftWithDictation("Fix the test ", "   ")).toBe("Fix the test ");
  });
});
