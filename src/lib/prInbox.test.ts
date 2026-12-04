import { describe, expect, it } from "vitest";
import {
  autofixPrompt,
  autofixedAt,
  ciLabel,
  evidenceLabel,
  mergeGate,
  prNeedsYou,
  prTermIds,
  sessionPr,
  AUTOFIX_BODY_CAP,
} from "./prInbox";
import type { PrOverview, ProofEvent } from "../types/domain";

const ov = (over: Partial<PrOverview["pr"]> = {}, ev: Partial<PrOverview["evidence"]> = {}) =>
  ({
    branch: "feat/x",
    gh: "ok",
    pr: {
      number: 41,
      url: "https://github.com/demo/demo-playground/pull/41",
      title: "Retry path",
      state: "OPEN",
      isDraft: false,
      headRef: "feat/x",
      baseRef: "main",
      headSha: "abc123",
      mergeState: "BLOCKED",
      reviewDecision: "",
      checks: [
        { name: "frontend", status: "failure" },
        { name: "backend", status: "success" },
      ],
      ci: "red",
      comments: [
        {
          id: 1,
          author: "reviewer-bot",
          bot: true,
          kind: "inline",
          body: "<!-- hidden -->\n**P1**  Preserve rules\n\nWhen the project already has rules…",
          path: "src/policy.rs",
          line: 439,
          createdAt: "2026-10-24T00:37:03Z",
        },
        {
          id: 2,
          author: "carla",
          bot: false,
          kind: "review",
          body: "Looks right, one nit.",
          createdAt: "2026-10-24T01:00:00Z",
        },
      ],
      ...over,
    },
    evidence: {
      branch: "feat/x",
      base: "main",
      commits: [
        {
          sha: "abc123",
          subject: "Fix",
          caseId: "term:sess-auth",
          turnId: "turn-001",
          termId: "sess-auth",
          actor: "agent",
          verification: "verified",
        },
        { sha: "def456", subject: "Manual tweak", verification: "unbound" },
      ],
      verified: 1,
      accepted: 0,
      unverified: 0,
      contradicted: 0,
      unbound: 1,
      allVerified: false,
      ...ev,
    },
  }) as PrOverview;

const autofixLine = (number: number, headSha: string): ProofEvent => ({
  seq: 1,
  ts: 1,
  caseId: "term:sess-auth",
  kind: "pr_autofix",
  actor: "human",
  payload: { number, headSha, commentIds: [1, 2] },
  prevHash: "",
  hash: "",
});

describe("prNeedsYou", () => {
  it("red CI is a decision whatever else is true", () => {
    expect(prNeedsYou(ov(), [])).toBe("ci_red");
  });
  it("fresh comments are a decision; once handed to the agent for this head they are not", () => {
    expect(prNeedsYou(ov({ ci: "pending" }), [])).toBe("comments");
    expect(prNeedsYou(ov({ ci: "pending" }), [autofixLine(41, "abc123")])).toBeNull();
    expect(prNeedsYou(ov({ ci: "pending" }), [autofixLine(41, "newpush")])).toBe("comments");
  });
  it("green and open is the merge word; running CI alone is only a chip", () => {
    expect(prNeedsYou(ov({ ci: "green", comments: [] }), [])).toBe("ready");
    expect(prNeedsYou(ov({ ci: "pending", comments: [] }), [])).toBeNull();
  });
  it("merged, closed, draft or dismissed PRs ask nothing", () => {
    expect(prNeedsYou(ov({ state: "MERGED" }), [])).toBeNull();
    expect(prNeedsYou(ov({ isDraft: true }), [])).toBeNull();
    expect(prNeedsYou(ov(), [], ["41:abc123"])).toBeNull();
    expect(prNeedsYou(null, [])).toBeNull();
  });
});

describe("mergeGate", () => {
  it("names what holds the automatic gate", () => {
    const g = mergeGate(ov());
    expect(g.gate).toBe("human");
    expect(g.reasons).toEqual(["1 commit the ledger never saw"]);
  });
  it("is by evidence only when every commit sits on a verified or accepted turn", () => {
    const g = mergeGate(
      ov(
        {},
        {
          commits: [
            { sha: "a", subject: "A", turnId: "t", termId: "s", verification: "verified" },
            { sha: "b", subject: "B", turnId: "u", termId: "s", verification: "accepted" },
          ],
          verified: 1,
          accepted: 1,
          unbound: 0,
          allVerified: true,
        },
      ),
    );
    expect(g).toEqual({ gate: "verified", reasons: [] });
  });
  it("an empty branch is never verified", () => {
    const g = mergeGate(ov({}, { commits: [], verified: 0, unbound: 0, allVerified: false }));
    expect(g.gate).toBe("human");
    expect(g.reasons[0]).toMatch(/no commits/);
  });
});

describe("autofixPrompt", () => {
  it("lists each comment with file and line, strips hidden markup, ends on the gate", () => {
    const p = autofixPrompt(ov());
    expect(p.startsWith("CI is red (frontend). Address the review comments on PR #41")).toBe(true);
    expect(p).toContain(
      "1. src/policy.rs:439 — @reviewer-bot: **P1** Preserve rules When the project",
    );
    expect(p).not.toContain("hidden");
    expect(p).toContain("2. review — @carla: Looks right, one nit.");
    expect(p).toContain("do not say it passes unless the run exits 0");
  });
  it("caps long bodies and says how many comments stay on the page", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({
      id: i,
      author: "r",
      bot: false,
      kind: "inline",
      body: "x".repeat(1000),
      path: "a.ts",
      line: i + 1,
      createdAt: "",
    }));
    const p = autofixPrompt(ov({ ci: "green", comments: many }));
    expect(p).not.toMatch(/^CI is red/);
    expect(p).toContain("(5 more on the PR page.)");
    const first = p.split("\n")[1];
    expect(first.length).toBeLessThan(AUTOFIX_BODY_CAP + 40);
    expect(first.endsWith("…")).toBe(true);
  });
  it("is empty without a PR", () => {
    expect(autofixPrompt({ ...ov(), pr: undefined })).toBe("");
  });
});

describe("labels", () => {
  it("reads the CI and the evidence in one word each", () => {
    expect(ciLabel("green")).toBe("CI green");
    expect(ciLabel("pending")).toBe("CI running");
    expect(ciLabel("none")).toBe("no CI");
    expect(evidenceLabel(ov())).toBe("verified 1/2");
    expect([...prTermIds(ov())]).toEqual(["sess-auth"]);
    expect(autofixedAt([autofixLine(41, "abc123")], 41, "abc123")).toBe(true);
  });
});

describe("sessionPr (U6b)", () => {
  const pr = (number: number, ci: string) => ({
    number,
    ci,
    url: `https://h/pull/${number}`,
    title: "t",
    isDraft: false,
    headSha: "a".repeat(40),
  });
  const checkouts = [
    { path: "/p", branch: "main", pr: pr(41, "pending") },
    { path: "/wt/a", branch: "feat/a", pr: pr(52, "green") },
    { path: "/wt/b/", branch: "feat/b", pr: pr(53, "red") },
    { path: "/wt/c", branch: "feat/c" },
  ];
  const inWt = (id: string, path: string) => ({ id, worktree: { path } });

  it("a worktree whose pull request was merged says so, unless another is open", () => {
    const merged = {
      number: 60,
      url: "https://h/pull/60",
      title: "t",
      mergedAt: "2026-12-04T00:00:00Z",
      headSha: "b".repeat(40),
    };
    const list = [
      { path: "/p", branch: "main" },
      { path: "/wt/done", branch: "feat/done", merged },
      { path: "/wt/again", branch: "feat/again", pr: pr(61, "pending"), merged },
    ];
    expect(sessionPr(inWt("s1", "/wt/done"), "/p", null, list)).toEqual({
      number: 60,
      ci: "merged",
    });
    expect(sessionPr(inWt("s2", "/wt/again"), "/p", null, list)).toEqual({
      number: 61,
      ci: "pending",
    });
  });

  it("two sessions in two worktrees show each its own pull request", () => {
    expect(sessionPr(inWt("s1", "/wt/a"), "/p", null, checkouts)).toEqual({
      number: 52,
      ci: "green",
    });
    expect(sessionPr(inWt("s2", "/wt/b"), "/p", null, checkouts)).toEqual({
      number: 53,
      ci: "red",
    });
  });

  it("whichever session is on stage: the overview is not what a worktree session reads", () => {
    // The overview is about the checkout on stage (here: another branch's PR).
    expect(sessionPr(inWt("s1", "/wt/a"), "/p", ov(), checkouts)).toEqual({
      number: 52,
      ci: "green",
    });
  });

  it("a worktree whose branch has no pull request shows none, not someone else's", () => {
    expect(sessionPr(inWt("s3", "/wt/c"), "/p", ov(), checkouts)).toBeUndefined();
    expect(sessionPr(inWt("s4", "/wt/unknown"), "/p", ov(), checkouts)).toBeUndefined();
  });

  it("a session in the project's own checkout shows the PR only when its commits are on it", () => {
    // ov(): the PR's evidence names sess-auth.
    expect(sessionPr({ id: "sess-auth" }, "/p", ov(), checkouts)).toMatchObject({ number: 41 });
    expect(sessionPr({ id: "other" }, "/p", ov(), checkouts)).toBeUndefined();
    expect(sessionPr({ id: "sess-auth" }, "/p", null, checkouts)).toBeUndefined();
  });

  it("it keeps that PR when a worktree session goes on stage and the overview becomes another PR's", () => {
    // The stage now holds #52 (a worktree's); #41 is still the project
    // checkout's open PR, and the evidence for it was read earlier.
    const stage = ov({ number: 52, ci: "green" }, { commits: [] });
    const remembered = { 41: ["sess-auth"] };
    expect(sessionPr({ id: "sess-auth" }, "/p", stage, checkouts, remembered)).toEqual({
      number: 41,
      ci: "pending",
    });
    // Remembered evidence is about one pull request, not about any.
    expect(
      sessionPr({ id: "sess-auth" }, "/p", stage, checkouts, { 99: ["sess-auth"] }),
    ).toBeUndefined();
    // And a pull request that is no longer open anywhere is not shown.
    expect(
      sessionPr({ id: "sess-auth" }, "/p", stage, [{ path: "/p", branch: "main" }], remembered),
    ).toBeUndefined();
  });
});
