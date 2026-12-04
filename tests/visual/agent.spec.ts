// The agent-operability gate (F6): an agent that only has the accessibility
// tree and the bridge must complete "start a session → decide → export a
// proof packet" in the v2 shell. No test ids, no CSS selectors: roles, names
// and labels only — what a computer-use agent or a screen reader gets.
import { test, expect, type Page } from "@playwright/test";

interface Bridge {
  listActions: () => { id: string; available: boolean }[];
  invoke: (id: string) => Promise<boolean>;
  state: () => {
    sessions: unknown[];
    pendingDecisions: number;
    destination: string;
  };
}
declare global {
  interface Window {
    __agentConsole: Bridge;
  }
}

async function open(page: Page, story: string) {
  await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (route) => void route.abort());
  await page.goto(`/iframe.html?id=${story}&viewMode=story`);
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });
}
const state = (page: Page) => page.evaluate(() => window.__agentConsole.state());

test("an agent drives the console by roles, names and the bridge", async ({ page }) => {
  await open(page, "app-v2--inbox-decisions");

  // The bridge publishes the action contract and the console's state.
  const actions = await page.evaluate(() => window.__agentConsole.listActions().map((a) => a.id));
  expect(actions).toContain("nav.proof");
  expect(actions).toContain("session.new");
  expect((await state(page)).pendingDecisions).toBe(4); // the approval queue

  // Decide: the read-only request, by its card's words and the button's name.
  const readOnly = page.getByRole("article").filter({ hasText: "Read-only" }).first();
  await readOnly.getByRole("button", { name: "Approve once" }).click();
  await expect(page.getByRole("article").filter({ hasText: "Read-only" })).toHaveCount(0);
  expect((await state(page)).pendingDecisions).toBe(3);

  // D14: a fetch outside the session's declared perimeter is high tier
  // whatever the tool — deny it by name.
  const outside = page.getByRole("article").filter({ hasText: "Outside the session perimeter" });
  await expect(outside).toContainText("pastebin.com");
  await expect(outside.getByRole("button", { name: "Approve once" })).toBeDisabled();
  await outside.getByRole("button", { name: "Deny" }).click();
  await expect(outside).toHaveCount(0);

  // A high-tier request refuses a bare click: the word must be typed first.
  const high = page.getByRole("article").filter({ hasText: "Irreversible" }).first();
  await expect(high.getByRole("button", { name: "Approve once" })).toBeDisabled();
  await high.getByLabel(/Type approve/).fill("approve");
  await expect(high.getByRole("button", { name: "Approve once" })).toBeEnabled();
  await high.getByRole("button", { name: "Approve once" }).click();
  // The edit: deny it. Leaving the Inbox with decisions pending would pop
  // the modal elsewhere — an agent clears its queue before moving on.
  await page
    .getByRole("article")
    .filter({ hasText: "Edits a file" })
    .first()
    .getByRole("button", { name: "Deny" })
    .click();
  await expect.poll(async () => (await state(page)).pendingDecisions).toBe(0);

  // Start a session from the Inbox header.
  const before = (await state(page)).sessions.length;
  // "New session" asks which agent, model and folder; Enter takes the last used.
  await page.getByRole("button", { name: "New session" }).click();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await state(page)).sessions.length).toBe(before + 1);

  // Go to Proof through the contract, not the mouse; export the case's packet.
  expect(await page.evaluate(() => window.__agentConsole.invoke("nav.proof"))).toBe(true);
  await expect.poll(async () => (await state(page)).destination).toBe("proof");
  await page.getByRole("button", { name: "export", exact: true }).first().click();
  await expect(page.getByText(/review before signing/i)).toBeVisible();
  await page.getByTitle("Sign the packet with the chosen redactions").click();
  await expect(page.getByText(/review before signing/i)).toBeHidden();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("the console answers an agent's MCP call and names it as the actor", async ({ page }) => {
  await open(page, "app-v2--settings-mcp");
  // The panel tells the user how to point an agent at this console.
  await expect(page.getByTestId("console-mcp-section")).toContainText(
    "claude mcp add agent-console",
  );
  await page.getByLabel("Agent name").fill("claude-desktop");
  await expect(page.getByTestId("console-mcp-section")).toContainText("--caller claude-desktop");

  // The Rust side emits console://call; the webview answers via console_reply.
  const before = (await state(page)).sessions.length;
  await page.evaluate(() =>
    (
      window as unknown as { __fixtures: { emit: (n: string, p: unknown) => Promise<void> } }
    ).__fixtures.emit("console://call", {
      id: 42,
      caller: "claude-desktop",
      tool: "new_session",
      arguments: { name: "docs", agent: "claude" },
    }),
  );
  await expect.poll(async () => (await state(page)).sessions.length).toBe(before + 1);
  const reply = await page.evaluate(() => {
    const log = (
      window as unknown as {
        __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
      }
    ).__fixtures.invokeLog;
    return log.find((l) => l.cmd === "console_reply")?.args;
  });
  expect(reply).toMatchObject({
    id: 42,
    result: { ok: true, result: { name: "docs", agent: "claude" } },
  });
  expect((await state(page)).sessions.some((s) => (s as { name: string }).name === "docs")).toBe(
    true,
  );
});

test("an agent's decline lands in the Inbox as a decision and is never retried", async ({
  page,
}) => {
  await open(page, "app-v2--inbox");
  const before = await page.locator("[data-testid^='decline-']").count();
  // The Rust side emits console://declined after witnessing the `decline` tool call.
  await page.evaluate(() =>
    (
      window as unknown as { __fixtures: { emit: (n: string, p: unknown) => Promise<void> } }
    ).__fixtures.emit("console://declined", {
      seq: 501,
      ts: Date.now(),
      caller: "codex-cli",
      kind: "decline",
      reason: "This would force-push over a branch other people share.",
      suggestion: "Open a PR instead.",
      session: "sess-auth",
      project: "/home/demo/code/demo-playground",
    }),
  );
  const card = page.locator("[data-testid^='decline-']").last();
  await expect(page.locator("[data-testid^='decline-']")).toHaveCount(before + 1);
  await expect(card).toContainText("Declined");
  await expect(card).toContainText("agent:codex-cli");
  await expect(card).toContainText("Open a PR instead.");
  // No retry affordance exists: only acknowledge or open the session.
  await expect(card.getByRole("button")).toHaveCount(2);
  await expect(card.getByRole("button", { name: /retry/i })).toHaveCount(0);
  await card.getByRole("button", { name: "Acknowledge" }).click();
  await expect(page.locator("[data-testid^='decline-']")).toHaveCount(before);
});

test("the reviewer agent's block is a decision: override needs a reason and the typed word", async ({
  page,
}) => {
  await open(page, "app-v2--inbox");
  const before = await page.locator("[data-testid^='review-']").count();
  // The Rust side emits console://review after witnessing review_verdict.
  await page.evaluate(() =>
    (
      window as unknown as { __fixtures: { emit: (n: string, p: unknown) => Promise<void> } }
    ).__fixtures.emit("console://review", {
      project: "/home/demo/code/demo-playground",
      verdict: {
        verdict: "block",
        findings: [
          {
            severity: "block",
            rule: "test_edited",
            title: "1 test file changed together with 1 source file",
            detail: "The prompt did not ask for test changes.",
            file: "tests/auth.test.ts",
            deterministic: true,
          },
        ],
        reviewer: "reviewer:codex",
        reviewerEngine: "codex",
        producerModel: "claude-opus-5-5",
        termId: "sess-auth",
        turnId: "turn-001",
        caseId: "case-2026-10-13",
        files: 2,
        tokens: 10,
        costUsd: 0,
        rationale: "The assertion was loosened.",
        seq: 901,
      },
    }),
  );
  const card = page.locator("[data-testid^='review-']").last();
  await expect(page.locator("[data-testid^='review-']")).toHaveCount(before + 1);
  await expect(card).toContainText("Reviewer blocks");
  await expect(card).toContainText("agent:reviewer:codex");
  await expect(card).toContainText("rule test_edited");

  // Override: a reason is required, and the high tier wants the typed word.
  await card.getByRole("button", { name: "Override" }).click();
  const record = card.getByRole("button", { name: "Record override" });
  await expect(record).toBeDisabled();
  await card
    .getByRole("textbox", { name: /override the reviewer/i })
    .fill("Known flaky assertion, tracked in #12.");
  await expect(record).toBeDisabled();
  await card.getByRole("textbox", { name: /type/i }).fill("approve");
  await expect(record).toBeEnabled();
  await record.click();
  await expect(page.locator("[data-testid^='review-']")).toHaveCount(before);
  const decided = await page.evaluate(() => {
    const log = (
      window as unknown as {
        __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
      }
    ).__fixtures.invokeLog;
    return log.find((l) => l.cmd === "review_decide")?.args;
  });
  expect(decided).toMatchObject({
    turnId: "turn-001",
    decision: "override",
    verdictSeq: 901,
    reason: "Known flaky assertion, tracked in #12.",
  });
});

test("the sponsor policy decides low-risk requests alone; the human sees the rest", async ({
  page,
}) => {
  await open(page, "app-v2--inbox");
  // Sponsor on, low threshold, no budget (the store is what the watcher reads).
  await page.evaluate(() =>
    (
      window as unknown as {
        __fixtures: { setFixture: (c: string, v: unknown) => void };
      }
    ).__fixtures.setFixture("sponsor_get", {
      objective: "ship",
      owner: "Carlos",
      weeklyBudgetUsd: 0,
      riskThreshold: "low",
      autoApprove: true,
    }),
  );
  // Clear the story's queued approval first: leaving the Inbox with a
  // decision pending pops the modal everywhere else (by design).
  await page
    .getByRole("article")
    .filter({ hasText: "Read-only" })
    .first()
    .getByRole("button", { name: "Deny" })
    .click();
  await expect.poll(async () => (await state(page)).pendingDecisions).toBe(0);
  await page.evaluate(() => window.__agentConsole.invoke("nav.jobs"));
  await expect(page.getByTestId("sponsor-bar")).toContainText("auto-approves ≤ low");
  await page.getByTestId("rail-inbox").click();
  await expect(page.getByTestId("inbox")).toBeVisible();
  const before = (await state(page)).pendingDecisions;

  const emit = (p: unknown) =>
    page.evaluate(
      (payload) =>
        (
          window as unknown as { __fixtures: { emit: (n: string, p: unknown) => Promise<void> } }
        ).__fixtures.emit("approval://request", payload),
      p,
    );
  // Low tier (git status; a runner like npm test is medium): taken by the policy, witnessed with the policy name.
  await emit({
    id: "apr-9001",
    ts: Date.now(),
    sessionDir: "/home/demo/.claude",
    cwd: "/home/demo/code/demo-playground",
    tool: "Bash",
    input: { command: "git status" },
    termId: "sess-auth",
  });
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const log = (
          window as unknown as {
            __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
          }
        ).__fixtures.invokeLog;
        return log.find((l) => l.cmd === "approval_respond" && l.args.id === "apr-9001")?.args;
      }),
    )
    .toMatchObject({ decision: "allow", policy: "sponsor:Carlos:low" });
  expect((await state(page)).pendingDecisions).toBe(before);
  // Medium tier (an edit): left for the human.
  await emit({
    id: "apr-9002",
    ts: Date.now(),
    sessionDir: "/home/demo/.claude",
    cwd: "/home/demo/code/demo-playground",
    tool: "Edit",
    input: {
      file_path: "/home/demo/code/demo-playground/src/x.ts",
      old_string: "a",
      new_string: "b",
    },
    termId: "sess-auth",
  });
  await expect(page.locator("[data-testid='decision-apr-9002']")).toBeVisible();
  expect((await state(page)).pendingDecisions).toBe(before + 1);
  await page
    .locator("[data-testid='decision-apr-9002']")
    .getByRole("button", { name: "Deny" })
    .click();
});

test("closing a session can ask the agent for a handoff note saved as memory", async ({ page }) => {
  await open(page, "app-v2--sessions");
  const typed = page.evaluate(
    () =>
      new Promise<string>((resolve) =>
        window.addEventListener("ac:term-input", (e) =>
          resolve((e as CustomEvent<{ sessionId: string; data: string }>).detail.data),
        ),
      ),
  );
  const row = page.getByTestId("session-sess-auth");
  await row.hover();
  await row.getByTestId("session-menu").click();
  await page.getByRole("menuitem", { name: /handoff note/ }).click();
  expect(await typed).toContain("handoff note");

  // The agent's next turn_end for that session carries the note; the console
  // saves it as a memory (learning_save_memory) — advisory, no merge power.
  // Build the new ledger from the fixture module's data through the story's own stores.
  await page.evaluate(() => {
    const fx = (
      window as unknown as { __fixtures: { setFixture: (c: string, v: unknown) => void } }
    ).__fixtures;
    const anyWin = window as unknown as { __proofEvents?: unknown[] };
    void anyWin;
    fx.setFixture("testigo_list", [
      {
        seq: 900,
        ts: Date.now(),
        caseId: "case-2026-10-13",
        turnId: "turn-900",
        kind: "prompt",
        termId: "sess-auth",
        actor: "human",
        payload: { prompt: "handoff" },
        prevHash: "0",
        hash: "1",
      },
      {
        seq: 901,
        ts: Date.now() + 1000,
        caseId: "case-2026-10-13",
        turnId: "turn-900",
        kind: "turn_end",
        termId: "sess-auth",
        actor: "agent",
        payload: {
          summary: "Done: fixed the token fixture. Pending: retry.ts refactor. Watch the 429 path.",
        },
        prevHash: "1",
        hash: "2",
      },
    ]);
  });
  await page.evaluate(() =>
    (
      window as unknown as { __fixtures: { emit: (n: string, p: unknown) => Promise<void> } }
    ).__fixtures.emit("hook://turn_end", {
      termId: "sess-auth",
      summary: "Done: fixed the token fixture.",
    }),
  );
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const log = (
          window as unknown as {
            __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
          }
        ).__fixtures.invokeLog;
        return log.find((l) => l.cmd === "learning_save_memory")?.args ?? null;
      }),
    )
    .toMatchObject({ name: expect.stringMatching(/^handoff-fix auth test-/) });
});

test("F1d: an unverified claim is a decision — accept records it, ask-for-evidence types the gate", async ({
  page,
}) => {
  await open(page, "app-v2--inbox");
  await expect(page.locator("[data-testid^='verification-']")).toHaveCount(0);
  // The Rust side writes the turn's verification line when the turn closes
  // and announces it; here the closed T1 turn gets an unverified verdict.
  await page.evaluate(async () => {
    const w = window as unknown as {
      __fixtures: {
        setFixture: (c: string, v: unknown) => void;
        getFixture: (c: string) => unknown;
        emit: (n: string, p: unknown) => Promise<void>;
        invokeLog: { cmd: string; args: Record<string, unknown> }[];
      };
    };
    const base = w.__fixtures.getFixture("testigo_list") as {
      seq: number;
      turnId?: string;
      termId?: string;
      kind: string;
      caseId: string;
    }[];
    const closed = base.find((e) => e.kind === "turn_end" && e.termId === "sess-auth");
    const line = {
      seq: 950,
      ts: Date.now(),
      caseId: closed?.caseId ?? "case-2026-10-13",
      turnId: closed?.turnId,
      kind: "verification",
      termId: "sess-auth",
      actor: "console",
      payload: {
        rulesVersion: 1,
        status: "unverified_claim",
        reason: '"all tests pass" but no check ran in this turn',
        coverage: "per_tool",
        commands: { total: 1, failed: 0 },
        checks: { passed: 0, failed: 0, empty: 0, unknown: 0, interrupted: 0 },
        claims: [{ phrase: "all tests pass", lang: "en", negated: false }],
        gates: { test: { command: "npm test", status: "not_run" } },
      },
      prevHash: "",
      hash: "",
    };
    w.__fixtures.setFixture("testigo_list", [...base, line]);
    await w.__fixtures.emit("ledger://appended", {
      projectRoot: "/home/demo/code/demo-playground",
      seq: 950,
      kind: "verification",
      termId: "sess-auth",
    });
  });
  const card = page.locator("[data-testid^='verification-']").first();
  await expect(card).toBeVisible({ timeout: 3000 });
  await expect(card).toContainText("Unverified claim");
  await expect(card).toContainText("“all tests pass”");
  await expect(card).toContainText("not run: test");
  // Accept as is: no reason needed for an unverified (not contradicted) claim.
  await card.getByRole("button", { name: "Accept as is" }).click();
  const decided = await page.evaluate(() =>
    (
      window as unknown as {
        __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
      }
    ).__fixtures.invokeLog.filter((c) => c.cmd === "verification_decide"),
  );
  expect(decided).toHaveLength(1);
  expect(decided[0].args).toMatchObject({
    termId: "sess-auth",
    verificationSeq: 950,
    decision: "accept",
  });
});

test("F4: a folder that would run hooks waits for trust — the card lists them and the answer is recorded", async ({
  page,
}) => {
  await open(page, "app-v2--inbox");
  await expect(page.getByTestId("trust-decision")).toHaveCount(0);
  // The folder changed since it was trusted: a hook file appeared.
  await page.evaluate(async () => {
    const w = window as unknown as {
      __fixtures: {
        setFixture: (c: string, v: unknown) => void;
        emit: (n: string, p: unknown) => Promise<void>;
      };
    };
    w.__fixtures.setFixture("trust_status", {
      state: "changed",
      decision: {
        decision: "trusted",
        digest: "abc",
        ts: Date.now() - 86_400_000,
        counts: { hooks: 0, mcp: 1, plugins: 0, rules: 0, instructions: 1, skills: 1, setup: 0 },
      },
      surface: {
        digest: "def",
        executes: true,
        counts: { hooks: 1, mcp: 1, plugins: 0, rules: 0, instructions: 1, skills: 1, setup: 1 },
        files: [
          {
            path: ".claude/hooks/post-commit.sh",
            sha256: "9f9f9f9f9f9f9f9f",
            bytes: 120,
            category: "hooks",
          },
          {
            path: ".claude/worktree-setup.json",
            sha256: "8e8e8e8e8e8e8e8e",
            bytes: 60,
            category: "setup",
          },
          { path: ".mcp.json", sha256: "1a2b3c4d5e6f", bytes: 212, category: "mcp" },
          { path: "CLAUDE.md", sha256: "2b3c4d5e6f7a", bytes: 1800, category: "instructions" },
          {
            path: ".claude/skills/vitest-focus/SKILL.md",
            sha256: "3c4d5e6f7a8b",
            bytes: 640,
            category: "skills",
          },
        ],
      },
    });
    await w.__fixtures.emit("console://trust", {
      project: "/home/demo/code/demo-playground",
      state: "changed",
    });
  });
  const card = page.getByTestId("trust-decision");
  await expect(card).toBeVisible({ timeout: 3000 });
  await expect(card).toContainText("Folder changed since you trusted it");
  await expect(card).toContainText("1 hook file · 1 setup command · 1 MCP config");
  await expect(card).toContainText(".claude/hooks/post-commit.sh");
  await card.getByRole("button", { name: "Trust this folder" }).click();
  const decided = await page.evaluate(() =>
    (
      window as unknown as {
        __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
      }
    ).__fixtures.invokeLog.filter((c) => c.cmd === "trust_decide"),
  );
  expect(decided).toHaveLength(1);
  expect(decided[0].args).toMatchObject({ decision: "trusted" });
  await expect(page.getByTestId("trust-decision")).toHaveCount(0);
});

test("F7: the PR is a decision — Auto-fix hands the comments to the agent, merging without full evidence needs a reason", async ({
  page,
}) => {
  await open(page, "app-v2--inbox-pull-request");
  const card = page.getByTestId("pr-41");
  await expect(card).toBeVisible({ timeout: 5000 });
  await expect(card.getByTestId("pr-ci")).toHaveText("CI red");
  await expect(card.getByTestId("pr-evidence")).toHaveText("verified 1/2");
  await expect(card.getByTestId("pr-gate")).toContainText("1 commit the ledger never saw");
  await expect(card).toContainText("src/policy.ts:439");
  // Auto-fix: the comments go into the agent as a prompt (not sent), and
  // the ledger names which ones.
  await card.getByRole("button", { name: "Auto-fix" }).click();
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
            }
          ).__fixtures.invokeLog.find((l) => l.cmd === "pr_autofix")?.args ?? null,
      ),
    )
    .toMatchObject({ number: 41, commentIds: [4365342431, 4365342447] });
  // Merge: one commit is unbound, so the automatic gate is closed; the
  // human's word needs a reason before the button enables.
  await page.goto("/iframe.html?id=app-v2--inbox-pull-request&viewMode=story");
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });
  const again = page.getByTestId("pr-41");
  await expect(again).toBeVisible({ timeout: 5000 });
  await expect(again.getByRole("button", { name: /^Merge$|^Merge when green$/ })).toHaveCount(0);
  await again.getByRole("button", { name: "Merge needs your word" }).click();
  const word = again.getByRole("button", { name: "Merge when green, on my word" });
  await expect(word).toBeDisabled();
  await again
    .getByRole("textbox", { name: /why you merge/i })
    .fill("Hand tweak reviewed line by line with Carla.");
  await expect(word).toBeEnabled();
  await word.click();
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
            }
          ).__fixtures.invokeLog.find((l) => l.cmd === "pr_merge")?.args ?? null,
      ),
    )
    .toMatchObject({
      number: 41,
      gate: "human",
      reason: "Hand tweak reviewed line by line with Carla.",
    });
});

test("F7: the session that produced the branch carries the PR and its CI on its row", async ({
  page,
}) => {
  await open(page, "app-v2--sessions");
  const chip = page.getByTestId("session-sess-auth").getByTestId("session-pr");
  await expect(chip).toBeVisible({ timeout: 5000 });
  await expect(chip).toHaveText("#41 · CI running");
  await expect(page.getByTestId("session-sess-retry").getByTestId("session-pr")).toHaveCount(0);
});

test("F8: remote devices — the listener starts on this machine, a pairing waits for the click here and is approved with a scope", async ({
  page,
}) => {
  await open(page, "app-v2--settings-permissions");
  // SEGURIDAD-MOVIL F2: the agent sandbox is the wall; the console says so
  // and turns it on in one click.
  const sandbox = page.getByTestId("sandbox-section");
  await expect(sandbox.getByTestId("sandbox-state")).toHaveText("not set");
  await sandbox.getByTestId("sandbox-enable").click();
  await expect(sandbox.getByTestId("sandbox-state")).toHaveText("on · project", { timeout: 3000 });
  await expect(sandbox.getByTestId("sandbox-enable")).toHaveCount(0);
  const section = page.getByTestId("remote-devices");
  await expect(section).toBeVisible({ timeout: 5000 });
  await expect(section.getByTestId("remote-state")).toHaveText("off");
  await expect(section).toContainText("Pixel (kitchen)");
  // MOVIL F1b: a subscribed device shows the push service, never the endpoint.
  await expect(section.getByTestId("remote-device-push")).toHaveText("push · fcm.googleapis.com");
  await expect(section).not.toContainText("demo-subscription");
  // MOVIL F0: the gap is the ledger's number, in words a human reads once.
  await expect(section.getByTestId("remote-gap")).toHaveText(
    "Last 7 days: 108 of 212 decisions timed out or were answered in the CLI before this screen saw them. The ones taken here waited 2 min at the 90th percentile and 31 h at most. A paired device catches them wherever you are.",
  );
  await section.getByTestId("remote-start-loopback").click();
  await expect(section.getByTestId("remote-state")).toHaveText("listening · loopback", {
    timeout: 3000,
  });
  await expect(section).toContainText("127.0.0.1:4870");
  const started = await page.evaluate(
    () =>
      (
        window as unknown as {
          __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
        }
      ).__fixtures.invokeLog.find((l) => l.cmd === "remote_server_start")?.args ?? null,
  );
  expect(started).toMatchObject({ bind: "loopback" });
  // The QR is one-time and carries the dial address.
  const pair = section.getByTestId("remote-pair");
  await expect(pair).toHaveText("pair a device on this machine");
  await pair.click();
  await expect(section.getByTestId("remote-offer")).toBeVisible({ timeout: 3000 });
  await expect(section.getByTestId("remote-offer")).toContainText("listen on the LAN");
  await expect(section.getByRole("textbox", { name: "Pairing link" })).toHaveValue(
    /agentconsole:\/\/pair\?d=.*&a=127\.0\.0\.1:4870/,
  );
  // A device dialled in: the Rust side announces it, the row waits for the human.
  await page.evaluate(async () => {
    const w = window as unknown as {
      __fixtures: {
        setFixture: (c: string, v: unknown) => void;
        getFixture: (c: string) => unknown;
        emit: (n: string, p: unknown) => Promise<void>;
      };
    };
    const base = w.__fixtures.getFixture("remote_server_start") as (
      a: Record<string, unknown>,
    ) => Record<string, unknown>;
    const st = base({ bind: "loopback" });
    w.__fixtures.setFixture("remote_status", {
      ...st,
      pending: [
        {
          id: "pend-1",
          label: "Carlos iPhone",
          publicKey: "aXBob25lLWtleS1kZW1v",
          proposedScope: "readApprovals",
          createdMs: Date.now(),
          sas: "kettle-orbit-mango-raven",
        },
      ],
    });
    await w.__fixtures.emit("remote://changed", null);
  });
  const row = section.getByTestId("remote-pending-row");
  await expect(row).toBeVisible({ timeout: 3000 });
  await expect(row).toContainText("Carlos iPhone");
  // F6: the four words to compare with the device's screen.
  await expect(row.getByTestId("remote-pending-sas")).toHaveText("kettle-orbit-mango-raven");
  await row.getByRole("combobox", { name: /scope for Carlos iPhone/i }).selectOption("readOnly");
  await row.getByRole("button", { name: "approve as read only" }).click();
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
            }
          ).__fixtures.invokeLog.find((l) => l.cmd === "remote_approve")?.args ?? null,
      ),
    )
    .toMatchObject({ pendingId: "pend-1", scope: "readOnly" });
});

test("MOVIL F0: an empty Inbox names last week's unseen decisions and offers to pair a device", async ({
  page,
}) => {
  await open(page, "app-v2--inbox-empty");
  const gap = page.getByTestId("inbox-gap");
  await expect(gap).toBeVisible({ timeout: 5000 });
  await expect(gap).toContainText("108 of 212 decisions timed out or were answered in the CLI");
  await page.getByRole("button", { name: "Pair a device" }).click();
  await expect(page.getByTestId("remote-devices")).toBeVisible({ timeout: 5000 });
  await expect(page.getByTestId("remote-devices").getByTestId("remote-gap")).toContainText(
    "108 of 212",
  );
});

test("F9: a fan-out compares the candidates' diffs, checks and verdicts; applying one is a confirmed merge", async ({
  page,
}) => {
  await open(page, "app-v2--work-room");
  // The fan-out toggle only exists for a working room.
  await expect(page.getByTestId("rt-fanout-toggle")).toHaveCount(0);
  await page.getByTestId("rt-mode-branch").getByRole("radio").check();
  const toggle = page.getByTestId("rt-fanout-toggle");
  await expect(toggle).toBeVisible();
  await toggle.getByRole("checkbox").check();
  await expect(page.getByRole("button", { name: "Start fan-out" })).toBeVisible();
  // The finished fan-out from the fixture: two candidates, two verdicts.
  const section = page.getByTestId("fanouts");
  await expect(section).toBeVisible({ timeout: 5000 });
  const a = section.getByTestId("fanout-candidate-p1");
  const b = section.getByTestId("fanout-candidate-p2");
  await expect(a).toContainText("2 files +41 −3");
  await expect(a).toContainText("1✓ 0✗");
  await expect(a).toContainText("verified");
  await expect(b).toContainText("0✓ 1✗");
  await expect(b).toContainText("contradicted");
  // Apply the verified one: a confirm, then the command with the pick.
  await a.getByRole("button", { name: "apply" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("fanout/fo-demo-1/p1");
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
            }
          ).__fixtures.invokeLog.find((l) => l.cmd === "fanout_apply")?.args ?? null,
      ),
    )
    .toMatchObject({ id: "fo-demo-1", participantId: "p1" });
});

test("F10: at the cap, the budget card offers to continue in OpenCode — a seeded session, the switch and the hand-over in the ledger", async ({
  page,
}) => {
  await open(page, "app-v2--inbox-decisions");
  const card = page.getByTestId("budget-sess-auth");
  await expect(card).toBeVisible();
  // The catalog is read live; the local open-weight model comes first.
  const picker = card.getByTestId("budget-model-sess-auth");
  await expect(picker).toHaveValue("ollama/qwen3-coder:30b", { timeout: 5000 });
  const before = await page.evaluate(() => window.__agentConsole.state().sessions.length);
  await card.getByRole("button", { name: "Continue in OpenCode" }).click();
  await expect
    .poll(async () => page.evaluate(() => window.__agentConsole.state().sessions.length))
    .toBe(before + 1);
  const names = await page.evaluate(() =>
    window.__agentConsole.state().sessions.map((s) => s.name),
  );
  expect(names).toContain("fix auth test ↪ opencode");
  const log = await page.evaluate(
    () =>
      (
        window as unknown as {
          __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
        }
      ).__fixtures.invokeLog,
  );
  const handoff = log.find((l) => l.cmd === "testigo_handoff")?.args;
  expect(handoff).toMatchObject({
    termId: "sess-auth",
    reason: "budget",
    to: "ollama/qwen3-coder:30b",
    toEngine: "opencode",
  });
  // The session's LAST witnessed turn is what travels, not its first.
  expect((handoff?.context as { prompt: string }).prompt).toContain(
    "Refactor retry.ts so backoff is configurable",
  );
  const budget = log.find((l) => l.cmd === "testigo_budget_event" && l.args.decision === "switch");
  expect(budget?.args).toMatchObject({ termId: "sess-auth", decision: "switch" });
  // The breach is answered: the card leaves.
  await expect(page.getByTestId("budget-sess-auth")).toHaveCount(0);
});

test("F10: a turn refused on the plan's quota is a decision — wait, or continue in OpenCode", async ({
  page,
}) => {
  await open(page, "app-v2--inbox");
  await expect(page.locator("[data-testid^='quota-']")).toHaveCount(0);
  // The hook closed the last turn of sess-auth with StopFailure rate_limit.
  await page.evaluate(async () => {
    const w = window as unknown as {
      __fixtures: {
        setFixture: (c: string, v: unknown) => void;
        getFixture: (c: string) => unknown;
        emit: (n: string, p: unknown) => Promise<void>;
      };
    };
    const base = w.__fixtures.getFixture("testigo_list") as { seq: number; caseId: string }[];
    const now = Date.now();
    const lines = [
      {
        seq: 960,
        ts: now - 1000,
        caseId: "case-2026-10-13",
        turnId: "turn-q1",
        kind: "prompt",
        termId: "sess-auth",
        actor: "human",
        payload: { prompt: "Add the retry path", cwd: "/home/demo/code/demo-playground" },
        prevHash: "",
        hash: "",
      },
      {
        seq: 961,
        ts: now,
        caseId: "case-2026-10-13",
        turnId: "turn-q1",
        kind: "turn_end",
        termId: "sess-auth",
        actor: "agent",
        payload: { failed: true, error: "rate_limit", summary: "", filesChanged: [] },
        prevHash: "",
        hash: "",
      },
    ];
    w.__fixtures.setFixture("testigo_list", [...base, ...lines]);
    await w.__fixtures.emit("ledger://appended", {
      projectRoot: "/home/demo/code/demo-playground",
      seq: 961,
      kind: "turn_end",
      termId: "sess-auth",
    });
  });
  const card = page.getByTestId("quota-sess-auth");
  await expect(card).toBeVisible({ timeout: 3000 });
  await expect(card).toContainText("Quota exhausted");
  await expect(card.getByTestId("quota-model-sess-auth")).toHaveValue("ollama/qwen3-coder:30b", {
    timeout: 5000,
  });
  await card.getByRole("button", { name: "Continue in OpenCode" }).click();
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
            }
          ).__fixtures.invokeLog.find((l) => l.cmd === "testigo_handoff")?.args ?? null,
      ),
    )
    .toMatchObject({ termId: "sess-auth", reason: "quota", toEngine: "opencode" });
});

test("F10: 'wait for the window' is remembered — the quota card stays away after leaving the Inbox", async ({
  page,
}) => {
  await open(page, "app-v2--inbox");
  await page.evaluate(async () => {
    const w = window as unknown as {
      __fixtures: {
        setFixture: (c: string, v: unknown) => void;
        getFixture: (c: string) => unknown;
        emit: (n: string, p: unknown) => Promise<void>;
      };
    };
    const base = w.__fixtures.getFixture("testigo_list") as unknown[];
    const now = Date.now();
    w.__fixtures.setFixture("testigo_list", [
      ...base,
      {
        seq: 970,
        ts: now - 1000,
        caseId: "case-2026-10-13",
        turnId: "turn-q2",
        kind: "prompt",
        termId: "sess-auth",
        actor: "human",
        payload: { prompt: "Again", cwd: "/home/demo/code/demo-playground" },
        prevHash: "",
        hash: "",
      },
      {
        seq: 971,
        ts: now,
        caseId: "case-2026-10-13",
        turnId: "turn-q2",
        kind: "turn_end",
        termId: "sess-auth",
        actor: "agent",
        payload: { failed: true, error: "rate_limit", summary: "", filesChanged: [] },
        prevHash: "",
        hash: "",
      },
    ]);
    await w.__fixtures.emit("ledger://appended", {
      projectRoot: "/home/demo/code/demo-playground",
      seq: 971,
      kind: "turn_end",
      termId: "sess-auth",
    });
  });
  const card = page.getByTestId("quota-sess-auth");
  await expect(card).toBeVisible({ timeout: 3000 });
  await card.getByRole("button", { name: "Wait for the window" }).click();
  await expect(page.getByTestId("quota-sess-auth")).toHaveCount(0);
  await page.getByTestId("rail-sessions").click();
  await page.getByTestId("rail-inbox").click();
  await expect(page.getByTestId("inbox")).toBeVisible();
  await expect(page.getByTestId("quota-sess-auth")).toHaveCount(0);
});

test("F11: the compliance pack is one click from the ledger — the result names the archive, its digest and what it holds", async ({
  page,
}) => {
  await open(page, "app-v2--proof-ledger");
  await expect(page.getByTestId("compliance-result")).toHaveCount(0);
  await page.getByTestId("compliance-pack-ledger").click();
  const result = page.getByTestId("compliance-result");
  await expect(result).toBeVisible({ timeout: 5000 });
  await expect(result).toContainText("compliance-ledger.zip");
  await expect(result).toContainText("3 weeks");
  await expect(result).toContainText("audit trail verified");
  await expect(result).toContainText("policy c0ffee012345");
  await expect(result).toContainText("9c1f0a7d3e5b");
  const call = await page.evaluate(
    () =>
      (
        window as unknown as {
          __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
        }
      ).__fixtures.invokeLog.find((l) => l.cmd === "testigo_compliance_pack")?.args ?? null,
  );
  expect(call).toMatchObject({ projectRoot: "/home/demo/code/demo-playground", caseId: null });
});

// U4a: the plan is a decision. Roles and names only, like the rest of this file.
const invokeLog = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
        }
      ).__fixtures.invokeLog,
  );

test("a plan is a card with no approve button: reject, request changes, or go to the terminal", async ({
  page,
}) => {
  await open(page, "app-v2--inbox-plan");
  const card = page.locator("[data-testid='decision-apr-0050']");
  await expect(card).toBeVisible();
  // The plan itself, rendered — not a JSON blob of the tool input.
  await expect(
    card.getByRole("heading", { name: "Plan: rate-limit the login endpoint" }),
  ).toBeVisible();
  await expect(card).toContainText("Add a per-IP counter");
  // The console does not approve a plan: there is no such button.
  await expect(card.getByRole("button", { name: /^approve( once)?$/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Always…" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Reject" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Approve in terminal" })).toBeVisible();
  await expect(page.getByTestId("plan-approve-note")).toContainText("only in its own dialog");

  // Request changes: nothing is sent until there is something to send.
  await card.getByRole("button", { name: "Request changes…" }).click();
  const send = page.getByRole("button", { name: "Send changes" });
  await expect(send).toBeDisabled();
  await page
    .getByRole("textbox", { name: "What to change in the plan" })
    .fill("Use 3 failures, not 5");
  await send.click();
  await expect
    .poll(async () => (await invokeLog(page)).find((l) => l.cmd === "plan_respond")?.args)
    .toMatchObject({ id: "apr-0050", decision: "request_changes" });
  await expect(card).toHaveCount(0);
  // Never an approval, by any command.
  const log = await invokeLog(page);
  expect(log.filter((l) => l.cmd === "approval_respond")).toHaveLength(0);
});

test("approve in terminal leaves the plan to the agent's own dialog and opens the session", async ({
  page,
}) => {
  await open(page, "app-v2--inbox-plan");
  await page
    .locator("[data-testid='decision-apr-0050']")
    .getByRole("button", { name: "Approve in terminal" })
    .click();
  await expect
    .poll(async () => (await invokeLog(page)).find((l) => l.cmd === "plan_respond")?.args)
    .toMatchObject({ id: "apr-0050", decision: "terminal" });
  await expect.poll(async () => (await state(page)).destination).toBe("sessions");
});

test("outside the Inbox a plan still gets the plan card: the modal offers no approve and no rule", async ({
  page,
}) => {
  await open(page, "app-v2--proof-plan-modal");
  const modal = page.getByTestId("plan-modal");
  await expect(modal).toBeVisible();
  await expect(
    modal.getByRole("heading", { name: "Plan: rate-limit the login endpoint" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve once" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Always…" })).toHaveCount(0);
  await modal.getByRole("button", { name: "Reject" }).click();
  await expect
    .poll(async () => (await invokeLog(page)).find((l) => l.cmd === "plan_respond")?.args)
    .toMatchObject({ id: "apr-0050", decision: "reject" });
  const log = await invokeLog(page);
  expect(log.filter((l) => l.cmd === "approval_respond")).toHaveLength(0);
  expect(log.filter((l) => /permission/.test(l.cmd) && /add|save|set/.test(l.cmd))).toHaveLength(0);
});

test("U6b: two sessions with two pull requests show each its own", async ({ page }) => {
  await open(page, "app-v2--sessions-two-prs");
  // The session in the project's checkout: the PR its commits are on.
  const auth = page.getByTestId("session-sess-auth").getByTestId("session-pr");
  await expect(auth).toHaveText("#41 · CI running", { timeout: 5000 });
  // The session in its own worktree: its branch's PR, with its own CI —
  // although it is not the session on stage.
  const retry = page.getByTestId("session-sess-retry").getByTestId("session-pr");
  await expect(retry).toHaveText("#52 · CI green");
  // Putting the other session on stage changes neither row's pull request —
  // although the stage's overview is now the worktree's PR, on which the
  // first session has no commit.
  await page.evaluate(() => {
    const fx = (
      window as unknown as {
        __fixtures: {
          getFixture: (c: string) => Record<string, unknown>;
          setFixture: (c: string, v: unknown) => void;
        };
      }
    ).__fixtures;
    const root = fx.getFixture("pr_status") as {
      pr: Record<string, unknown>;
      evidence: Record<string, unknown>;
    };
    fx.setFixture("pr_status", {
      ...root,
      branch: "ac/retry-path",
      pr: { ...root.pr, number: 52, url: "https://github.com/demo/demo-playground/pull/52" },
      evidence: { ...root.evidence, commits: [] },
    });
    // #41 is still open, on the project's own checkout.
    const list = fx.getFixture("pr_checkouts") as {
      checkouts: { path: string; branch: string; pr?: unknown }[];
    };
    fx.setFixture("pr_checkouts", {
      ...list,
      checkouts: list.checkouts.map((c, i) =>
        i === 0 ? { ...c, pr: { ...(root.pr as object), number: 41, ci: "pending" } } : c,
      ),
    });
  });
  await page.getByTestId("session-sess-retry").click();
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            window as unknown as { __fixtures: { invokeLog: { cmd: string }[] } }
          ).__fixtures.invokeLog.filter((l) => l.cmd === "pr_status").length,
      ),
    )
    .toBeGreaterThan(1);
  await expect(retry).toHaveText("#52 · CI green");
  await expect(auth).toHaveText("#41 · CI running");
});

test("U6b: a merged pull request offers to archive the session and clean up, and does it only when confirmed", async ({
  page,
}) => {
  await open(page, "app-v2--sessions-pr-merged");
  const row = page.getByTestId("session-sess-retry");
  await expect(row.getByTestId("session-pr")).toHaveText("#52 · merged", { timeout: 5000 });
  await expect(page.getByTestId("worktree-merged")).toHaveText("PR #52 merged");
  const discards = () =>
    page.evaluate(() =>
      (
        window as unknown as {
          __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
        }
      ).__fixtures.invokeLog
        .filter((e) => e.cmd === "worktree_discard_merged" || e.cmd === "worktree_discard")
        .map((e) => e.args),
    );
  // Offered: nothing has been removed by the merge itself.
  expect(await discards()).toEqual([]);
  await page.getByRole("button", { name: "Archive and clean up…" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("moves to History");
  // Cancel leaves everything as it was.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(await discards()).toEqual([]);
  await expect(row).toBeVisible();

  await page.getByRole("button", { name: "Archive and clean up…" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Archive and clean up" }).click();
  await expect(row).toHaveCount(0);
  // The backend is given the merged commit to check the worktree against,
  // and is not told to lose files the dialog did not name.
  expect(await discards()).toMatchObject([
    { branch: "ac/retry-path", expectedHead: "5e1f9d2c".repeat(5), acceptDirty: false },
  ]);
  // The session is in History, not gone.
  await page.getByRole("button", { name: /History/ }).click();
  await expect(page.getByTestId("session-sess-retry")).toBeVisible();
});
