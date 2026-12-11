import { describe, expect, it } from "vitest";
import {
  COMMENT_QUOTE_MAX,
  COMMENT_TEXT_MAX,
  anchorOf,
  buildReviewPrompt,
  cleanComment,
  referenceOf,
  sortComments,
  unifiedLineRefs,
  type ReviewComment,
} from "./reviewComments";

const c = (over: Partial<ReviewComment>): ReviewComment => ({
  id: "c1",
  path: "src/a.ts",
  line: 1,
  side: "new",
  quote: "",
  text: "fix",
  ...over,
});

describe("unifiedLineRefs", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 111..222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -10,3 +10,4 @@ fn x()",
    " keep",
    "-gone",
    "+added one",
    "+added two",
    " tail",
    "\\ No newline at end of file",
  ].join("\n");

  it("numbers content lines on each side and skips headers and marks", () => {
    const refs = unifiedLineRefs(diff);
    expect(refs.slice(0, 5)).toEqual([null, null, null, null, null]);
    expect(refs[5]).toEqual({ oldNo: 10, newNo: 10, kind: "ctx", text: "keep" });
    expect(refs[6]).toEqual({ oldNo: 11, newNo: null, kind: "del", text: "gone" });
    expect(refs[7]).toEqual({ oldNo: null, newNo: 11, kind: "add", text: "added one" });
    expect(refs[8]).toMatchObject({ newNo: 12 });
    expect(refs[9]).toEqual({ oldNo: 12, newNo: 13, kind: "ctx", text: "tail" });
    expect(refs[10]).toBeNull();
  });

  it("a comment points at the new file, or at the old one for a removed line", () => {
    const refs = unifiedLineRefs(diff);
    expect(anchorOf(refs[7]!)).toEqual({ line: 11, side: "new" });
    expect(anchorOf(refs[6]!)).toEqual({ line: 11, side: "old" });
    expect(anchorOf(refs[5]!)).toEqual({ line: 10, side: "new" });
    expect(anchorOf({ oldNo: null, newNo: null })).toBeNull();
  });
});

describe("buildReviewPrompt", () => {
  it("three comments become one prompt with the three references in reading order", () => {
    const prompt = buildReviewPrompt(
      [
        c({ id: "3", path: "src/b.ts", line: 4, text: "third" }),
        c({ id: "2", path: "src/a.ts", line: 40, quote: "  let y = 2;  ", text: "second" }),
        c({ id: "1", path: "src/a.ts", line: 7, side: "old", quote: "old()", text: "first" }),
      ],
      ["src/a.ts", "src/b.ts"],
    );
    expect(prompt).toBe(
      [
        "Review comments on the current changes (3):",
        "",
        "1. src/a.ts:7 (removed line)",
        "   > old()",
        "   first",
        "",
        "2. src/a.ts:40",
        "   > let y = 2;",
        "   second",
        "",
        "3. src/b.ts:4",
        "   third",
      ].join("\n"),
    );
  });

  it("keeps a multi-line comment under its own number", () => {
    expect(buildReviewPrompt([c({ line: 2, text: "one\ntwo" })])).toBe(
      "Review comment on the current changes:\n\n1. src/a.ts:2\n   one\n   two",
    );
  });

  it("nothing to send is an empty prompt", () => {
    expect(buildReviewPrompt([])).toBe("");
  });
});

describe("sortComments", () => {
  it("follows the changes list, then the line; unlisted files go last by name", () => {
    const sorted = sortComments(
      [
        c({ id: "z", path: "z.ts" }),
        c({ id: "b9", path: "b.ts", line: 9 }),
        c({ id: "m", path: "m.ts" }),
        c({ id: "b2n", path: "b.ts", line: 2 }),
        c({ id: "b2o", path: "b.ts", line: 2, side: "old" }),
      ],
      ["b.ts"],
    );
    expect(sorted.map((x) => x.id)).toEqual(["b2o", "b2n", "b9", "m", "z"]);
  });
});

describe("cleanComment and referenceOf", () => {
  it("trims and bounds; an empty comment is not a comment", () => {
    expect(cleanComment("   ", "x")).toBeNull();
    const kept = cleanComment(` ${"t".repeat(COMMENT_TEXT_MAX + 9)} `, "q".repeat(999))!;
    expect(kept.text.length).toBe(COMMENT_TEXT_MAX);
    expect(kept.quote.length).toBe(COMMENT_QUOTE_MAX);
  });
  it("names the removed side", () => {
    expect(referenceOf({ path: "a", line: 3, side: "new" })).toBe("a:3");
    expect(referenceOf({ path: "a", line: 3, side: "old" })).toBe("a:3 (removed line)");
  });
});
