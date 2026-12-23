// Behavioural check of the shell wiring the screenshots cannot see: the
// window events the palette and voice commands dispatch must still reach the
// (now store-backed) shell after the App.tsx extraction.
import { test, expect, type Page } from "@playwright/test";

const fire = (page: Page, name: string, detail?: unknown) =>
  page.evaluate(
    ([n, d]) => window.dispatchEvent(new CustomEvent(n as string, { detail: d })),
    [name, detail],
  );

test("palette window events drive the shell", async ({ page }) => {
  await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (route) => void route.abort());
  await page.goto("/iframe.html?id=app-v2--sessions&viewMode=story");
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });

  await fire(page, "ac:open-tab", "changes");
  await expect(page.getByRole("tab", { name: /Changes/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("inspector")).toContainText("File");
  await fire(page, "ac:open-tab", "terminal");
  await expect(page.getByRole("tab", { name: "Conversation" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // Ctrl+E / "compose prompt" focuses the conversation's draft.
  await fire(page, "ac:toggle-composer");
  await expect(page.getByRole("textbox", { name: /prompt/i })).toBeFocused();

  await expect(page.getByTestId("sessions-list")).toBeVisible();
  await fire(page, "ac:toggle-sidebar");
  await expect(page.getByTestId("sessions-list")).toBeHidden();
  await page.getByRole("button", { name: "Getting started guide" }).click();
  await expect(page.getByText(/getting started/i).first()).toBeVisible();
});

const WORKBENCH_TABS = [
  "turns",
  "proof",
  "skills",
  "advisor",
  "learning",
  "context",
  "roundtable",
  "jobs",
  "schedule",
  "permissions",
  "vault",
  "plugins",
  "mcp",
  "jira",
  "teams",
  "agenda",
  "notes",
  "transfer",
  "feedback",
];

test("every workbench panel is reachable by deep link (UI-2026-10 F2 gate)", async ({ page }) => {
  await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (route) => void route.abort());
  await page.goto("/iframe.html?id=app-v2--inbox&viewMode=story");
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });
  const shell = page.getByTestId("shell-v2");
  for (const tab of WORKBENCH_TABS) {
    await fire(page, "ac:open-workbench-tab", tab);
    const dest = tab === "turns" || tab === "proof" ? "proof" : null;
    if (dest) await expect(shell).toHaveAttribute("data-destination", "proof");
    else {
      await expect(shell).not.toHaveAttribute("data-destination", "inbox");
      await expect(page.getByTestId("center-panel")).toBeVisible();
      await expect(page.getByTestId(`list-${tab}`)).toHaveAttribute("aria-current", "true");
    }
  }
});

test("v2 shell: rail, palette deep links and the decisions signal", async ({ page }) => {
  await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (route) => void route.abort());
  await page.goto("/iframe.html?id=app-v2--sessions&viewMode=story");
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });
  const shell = page.getByTestId("shell-v2");
  await expect(shell).toHaveAttribute("data-destination", "sessions");
  await expect(page.getByTestId("inspector")).toContainText("Turn");

  await page.getByTestId("rail-work").click();
  await expect(shell).toHaveAttribute("data-destination", "work");
  await expect(page.getByTestId("center-panel")).toContainText("Jobs");

  await page.getByTestId("list-notes").click();
  await expect(page.getByTestId("center-panel")).toContainText("Notes");

  // A palette deep link to a settings tab pulls the shell to Settings.
  await fire(page, "ac:open-workbench-tab", "vault");
  await expect(shell).toHaveAttribute("data-destination", "settings");
  await expect(page.getByTestId("center-panel")).toContainText("Vault");

  await page.getByTestId("sb-decisions").click();
  await expect(shell).toHaveAttribute("data-destination", "inbox");
  await expect(page.getByTestId("inbox")).toBeVisible();

  // Workspace button / palette toggle collapse the list pane in this shell.
  await page.getByTestId("rail-settings").click();
  await expect(page.getByTestId("list-pane")).toBeVisible();
  await fire(page, "ac:toggle-sidebar");
  await expect(page.getByTestId("list-pane")).toBeHidden();
});

test("v2 inbox: tiers gate the decision, deny removes the card", async ({ page }) => {
  await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (route) => void route.abort());
  await page.goto("/iframe.html?id=app-v2--inbox-decisions&viewMode=story");
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });
  const cards = page.locator("[data-testid^='decision-']");
  await expect(cards).toHaveCount(4);

  // D14: reaching outside the session perimeter is high tier, whatever the tool.
  await expect(page.locator("[data-testid='decision-apr-0045']")).toHaveAttribute(
    "data-tier",
    "high",
  );

  // High tier: Approve stays disabled until the word is typed.
  const high = page.locator("[data-testid='decision-apr-0043']");
  await expect(high).toHaveAttribute("data-tier", "high");
  const approve = high.getByRole("button", { name: "Approve once" });
  await expect(approve).toBeDisabled();
  await high.getByLabel(/Type approve/).fill("approve");
  await expect(approve).toBeEnabled();

  // Low tier: no typed word; Deny answers the hook and the card leaves.
  const low = page.locator("[data-testid='decision-apr-0042']");
  await expect(low).toHaveAttribute("data-tier", "low");
  await low.getByRole("button", { name: "Deny" }).click();
  await expect(cards).toHaveCount(3);
  await expect(page.getByTestId("budget-sess-auth")).toBeVisible();
});

test("v2 sessions: the conversation is the stage, the terminal a drawer", async ({ page }) => {
  await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (route) => void route.abort());
  await page.goto("/iframe.html?id=app-v2--sessions&viewMode=story");
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });
  await expect(page.getByTestId("conversation")).toBeVisible();
  await expect(page.getByTestId("turn")).toHaveCount(3);
  await expect(page.getByTestId("turn").last()).toHaveAttribute("data-live", "true");

  // The drawer is open by default (terminal first); Ctrl+` hides it and
  // the PTY stays mounted either way.
  const drawer = page.getByTestId("terminal-drawer");
  await expect(drawer).toHaveAttribute("data-open", "true");
  await expect(drawer.locator(".terminals-stack > *")).toHaveCount(1);
  await page.keyboard.press("Control+`");
  await expect(drawer).not.toHaveAttribute("data-open", "true");
  await expect(drawer.locator(".terminals-stack > *")).toHaveCount(1);
  await page.keyboard.press("Control+`");
  await expect(drawer).toHaveAttribute("data-open", "true");

  // Sending from the composer types into the active session's PTY: the text,
  // then Enter as its own keystroke. Plain Enter sends (Shift+Enter adds a
  // line), and the prompt is echoed at once so the click never looks dead.
  await page.evaluate(() => {
    const w = window as unknown as { __termInputs: { sessionId: string; data: string }[] };
    w.__termInputs = [];
    window.addEventListener("ac:term-input", (e) =>
      w.__termInputs.push((e as CustomEvent<{ sessionId: string; data: string }>).detail),
    );
  });
  const prompt = page.getByLabel("Prompt for the agent");
  await prompt.fill("Add a changelog");
  await page.keyboard.press("Shift+Enter");
  await prompt.type(" entry");
  await expect(prompt).toHaveValue("Add a changelog\n entry");
  await prompt.fill("Add a changelog entry");
  await page.keyboard.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __termInputs: { data: string }[] }).__termInputs.map((d) => d.data),
      ),
    )
    .toEqual(["Add a changelog entry", "\r"]);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __termInputs: { sessionId: string }[] }).__termInputs[0].sessionId,
    ),
  ).toBe("sess-auth");
  await expect(page.getByTestId("pending-prompt")).toContainText("Add a changelog entry");
  await expect(prompt).toHaveValue("");
  await expect(prompt).toBeFocused();

  // A file chip opens Changes at that file.
  await page.getByTestId("diff-block").first().getByRole("button").first().click();
  await expect(page.getByRole("tab", { name: /Changes/ })).toHaveAttribute("aria-selected", "true");
});

test("the conversation follows the ledger live: an appended line shows without a new prompt", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  // The live turn is still "working" in the story's ledger.
  await expect(page.getByTestId("conversation")).toContainText("Working…");
  // The Rust side appends the turn's close and announces it AFTER the write.
  await page.evaluate(async () => {
    const w = window as unknown as {
      __fixtures: {
        setFixture: (c: string, v: unknown) => void;
        emit: (n: string, p: unknown) => Promise<void>;
        getFixture: (c: string) => unknown;
      };
    };
    const base = w.__fixtures.getFixture("testigo_list") as {
      seq: number;
      turnId?: string;
      termId?: string;
      kind: string;
    }[];
    const live = [...base].reverse().find((e) => e.kind === "prompt" && e.termId === "sess-auth");
    const close = {
      seq: 900,
      ts: Date.now(),
      caseId: "case-2026-10-13",
      turnId: live?.turnId,
      kind: "turn_end",
      termId: "sess-auth",
      actor: "agent",
      payload: { summary: "Backoff is now configurable through RetryOptions.", filesChanged: [] },
      prevHash: "",
      hash: "",
    };
    w.__fixtures.setFixture("testigo_list", [...base, close]);
    await w.__fixtures.emit("ledger://appended", {
      projectRoot: "/home/demo/code/demo-playground",
      seq: 900,
      kind: "turn_end",
      termId: "sess-auth",
    });
  });
  await expect(page.getByTestId("conversation")).toContainText(
    "Backoff is now configurable through RetryOptions.",
    { timeout: 3000 },
  );
  await expect(page.getByTestId("conversation")).not.toContainText("Working…");
});

test("Ctrl+Enter queues for later; the prompt goes out on its own when the turn ends", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  await page.evaluate(() => {
    const w = window as unknown as { __termInputs: { data: string }[] };
    w.__termInputs = [];
    window.addEventListener("ac:term-input", (e) =>
      w.__termInputs.push((e as CustomEvent<{ data: string }>).detail),
    );
  });
  const prompt = page.getByLabel("Prompt for the agent");
  await expect(page.getByTestId("conversation")).toContainText("Working…");
  await prompt.fill("Then add the changelog entry");
  await page.keyboard.press("Control+Enter");
  // Queued, visible, not sent: the turn is still live.
  await expect(page.getByTestId("prompt-queue")).toContainText("Then add the changelog entry");
  await expect(page.getByTestId("prompt-queue")).toContainText("next, when this turn ends");
  await expect(prompt).toHaveValue("");
  expect(
    await page.evaluate(
      () => (window as unknown as { __termInputs: unknown[] }).__termInputs.length,
    ),
  ).toBe(0);

  // The turn ends (the ledger appends its close and announces it).
  await page.evaluate(async () => {
    const w = window as unknown as {
      __fixtures: {
        setFixture: (c: string, v: unknown) => void;
        emit: (n: string, p: unknown) => Promise<void>;
        getFixture: (c: string) => unknown;
      };
    };
    const base = w.__fixtures.getFixture("testigo_list") as {
      turnId?: string;
      termId?: string;
      kind: string;
    }[];
    const live = [...base].reverse().find((e) => e.kind === "prompt" && e.termId === "sess-auth");
    w.__fixtures.setFixture("testigo_list", [
      ...base,
      {
        seq: 901,
        ts: Date.now(),
        caseId: "case-2026-10-13",
        turnId: live?.turnId,
        kind: "turn_end",
        termId: "sess-auth",
        actor: "agent",
        payload: { summary: "Done.", filesChanged: [] },
        prevHash: "",
        hash: "",
      },
    ]);
    await w.__fixtures.emit("ledger://appended", {
      projectRoot: "/home/demo/code/demo-playground",
      seq: 901,
      kind: "turn_end",
      termId: "sess-auth",
    });
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __termInputs: { data: string }[] }).__termInputs.map((d) => d.data),
      ),
    )
    .toEqual(["Then add the changelog entry", "\r"]);
  await expect(page.getByTestId("prompt-queue")).toHaveCount(0);
  await expect(page.getByTestId("pending-prompt")).toContainText("Then add the changelog entry");
});

test("v2 proof: the ledger map selects a turn into the inspector", async ({ page }) => {
  await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (route) => void route.abort());
  await page.goto("/iframe.html?id=app-v2--proof-ledger&viewMode=story");
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });
  await expect(page.getByTestId("ledger-minimap")).toBeVisible();
  await expect(page.getByTestId("inspector")).toBeHidden();
  await page.getByTestId("minimap-turn-turn-002").click();
  await expect(page.getByTestId("inspector")).toContainText("Turn");
  await expect(page.getByTestId("turn-inspector")).toContainText("turn-002");
  await expect(page.getByTestId("turn-inspector")).toContainText("commit");
  // No event's payload is cut at the column's edge: the pairs wrap.
  const cut = await page
    .getByTestId("turn-inspector")
    .evaluate(
      (root) =>
        Array.from(root.querySelectorAll("li > div")).filter(
          (el) => el.scrollWidth > el.clientWidth + 1,
        ).length,
    );
  expect(cut).toBe(0);
  // In a short window the panel scrolls by itself: the last event is reached
  // with the keyboard, not clipped by the shell.
  await page.setViewportSize({ width: 1280, height: 420 });
  const panel = page.getByTestId("turn-inspector");
  await panel.focus();
  await page.keyboard.press("End");
  await expect
    .poll(() =>
      panel.evaluate(
        (el) => el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1,
      ),
    )
    .toBe(true);
  await expect(panel.locator("ol > li").last()).toBeInViewport();
});

test("v2 sessions list: grouped by attention, WIP visible, files under Preview", async ({
  page,
}) => {
  await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (route) => void route.abort());
  await page.goto("/iframe.html?id=app-v2--sessions&viewMode=story");
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });
  const list = page.getByTestId("sessions-list");
  await expect(list).toContainText("Stopped");
  await expect(page.getByTestId("session-sess-retry")).toContainText("ac/retry-path");
  // Each row names its engine and branch, and says what the session is at:
  // the count of tool calls and the last one — never a command line.
  const auth = page.getByTestId("session-sess-auth");
  await expect(auth.getByTestId("session-where")).toHaveText("Claude");
  await expect(auth.getByTestId("session-line")).toHaveText("2 tool calls · last Edit");
  await expect(page.getByTestId("session-sess-retry").getByTestId("session-where")).toHaveText(
    "Codex · ac/retry-path",
  );
  // A stopped session has nothing to report on a third line.
  await expect(page.getByTestId("session-sess-retry").getByTestId("session-line")).toHaveCount(0);
  // F6: the project files moved out of the list, under Preview.
  await expect(list).not.toContainText("package.json");
  await page.getByRole("tab", { name: "Preview" }).click();
  await expect(page.getByTestId("preview-files")).toContainText("package.json");
  await page.getByRole("tab", { name: "Conversation" }).click();
  await page.getByTestId("sessions-new").click();
  await expect(page.getByRole("listbox", { name: "Choose an agent and model" })).toBeVisible();
});

async function openV2(page: Page, story: string) {
  await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (route) => void route.abort());
  await page.goto(`/iframe.html?id=${story}&viewMode=story`);
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });
}

test("a queued prompt waits for a stopped session instead of looping", async ({ page }) => {
  await openV2(page, "app-v2--sessions");
  await page.evaluate(() => {
    const w = window as unknown as { __termInputs: { data: string }[] };
    w.__termInputs = [];
    window.addEventListener("ac:term-input", (e) =>
      w.__termInputs.push((e as CustomEvent<{ data: string }>).detail),
    );
  });
  const prompt = page.getByLabel("Prompt for the agent");
  await expect(page.getByTestId("conversation")).toContainText("Working…");
  await prompt.fill("Then add the changelog entry");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByTestId("prompt-queue")).toContainText("next, when this turn ends");

  // The PTY exits (the session is "stopped"), then the turn closes. Before
  // the fix, a failed delivery re-queued the prompt and re-ran the sender
  // forever: the webview froze.
  await page.evaluate(async () => {
    const w = window as unknown as {
      __fixtures: {
        invokeLog: { cmd: string; args: Record<string, unknown> }[];
        setFixture: (c: string, v: unknown) => void;
        emit: (n: string, p: unknown) => Promise<void>;
        getFixture: (c: string) => unknown;
      };
    };
    for (const s of w.__fixtures.invokeLog.filter((i) => i.cmd === "term_spawn")) {
      await w.__fixtures.emit("term://exit", {
        id: `term-${String(s.args.termKey ?? "x")}`,
        code: 0,
      });
    }
    const base = w.__fixtures.getFixture("testigo_list") as {
      turnId?: string;
      termId?: string;
      kind: string;
    }[];
    const live = [...base].reverse().find((e) => e.kind === "prompt" && e.termId === "sess-auth");
    w.__fixtures.setFixture("testigo_list", [
      ...base,
      {
        seq: 901,
        ts: Date.now(),
        caseId: "case-2026-10-13",
        turnId: live?.turnId,
        kind: "turn_end",
        termId: "sess-auth",
        actor: "agent",
        payload: { summary: "Done.", filesChanged: [] },
        prevHash: "",
        hash: "",
      },
    ]);
    await w.__fixtures.emit("ledger://appended", {
      projectRoot: "/home/demo/code/demo-playground",
      seq: 901,
      kind: "turn_end",
      termId: "sess-auth",
    });
  });
  await expect(page.getByTestId("conversation")).toContainText("Done.");
  // Still queued, labelled, nothing typed, and the page answers.
  await expect(page.getByTestId("prompt-queue")).toContainText("waiting for the session");
  await page.waitForTimeout(500);
  expect(
    await page.evaluate(
      () => (window as unknown as { __termInputs: unknown[] }).__termInputs.length,
    ),
  ).toBe(0);
  await expect(page.getByTestId("prompt-queue").locator("li")).toHaveCount(1);
});

test("terminal first: open by default at 60 %, foldable chat, resizable and remembered", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  const centre = page.getByTestId("sessions-center");
  const drawer = page.getByTestId("terminal-drawer");
  await expect(drawer).toHaveAttribute("data-open", "true");
  const ratio = async () => {
    const c = (await centre.boundingBox())!;
    const d = (await drawer.boundingBox())!;
    return d.height / c.height;
  };
  expect(await ratio()).toBeGreaterThan(0.55);
  expect(await ratio()).toBeLessThan(0.65);

  // Hide the chat: the terminal takes the whole centre; show it back.
  await page.getByTestId("toggle-chat").click();
  await expect(drawer).toHaveAttribute("data-full", "true");
  await expect(page.getByTestId("conversation")).toBeHidden();
  expect(await ratio()).toBeGreaterThan(0.97);
  await page.getByTestId("toggle-chat").click();
  await expect(page.getByTestId("conversation")).toBeVisible();

  // Drag the strip up by a quarter of the centre: the drawer grows and the
  // new size is remembered; double-click resets.
  const strip = page.getByTestId("drawer-strip");
  const s = (await strip.boundingBox())!;
  const c = (await centre.boundingBox())!;
  await page.mouse.move(s.x + 40, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(s.x + 40, s.y + s.height / 2 - c.height * 0.2, { steps: 6 });
  await page.mouse.up();
  expect(await ratio()).toBeGreaterThan(0.75);
  const saved = await page.evaluate(
    () => JSON.parse(localStorage.getItem("agent-console:shell-v2") ?? "{}").drawerPct,
  );
  expect(saved).toBeGreaterThan(75);
  await strip.dblclick();
  expect(await ratio()).toBeGreaterThan(0.55);
  expect(await ratio()).toBeLessThan(0.65);
});

const termOut = (page: Page, id: string, data: string) =>
  page.evaluate(
    ([i, d]) =>
      (
        window as unknown as { __fixtures: { emit: (n: string, p: unknown) => Promise<void> } }
      ).__fixtures.emit("term://output", { id: i, data: d }),
    [id, data],
  );

/// How many agent launches the terminal has typed so far.
const launchesTyped = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
        }
      ).__fixtures.invokeLog.filter(
        (e) => e.cmd === "term_write" && /^(claude|codex|opencode)\b/.test(String(e.args.data)),
      ).length,
  );

test("F4 gate in Sessions: the folder-trust card holds the launch in the conversation, answering it starts the agent", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions-trust-folder");
  const card = page.getByTestId("card-trust-folder");
  await expect(card).toBeVisible();
  await expect(card).toContainText("Folder changed since you trusted it");
  await expect(card).toContainText("waits in this terminal until you answer");
  // Nothing launched: the terminal typed no agent command.
  await page.waitForTimeout(1200);
  const typed = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
          }
        ).__fixtures.invokeLog.filter(
          (e) => e.cmd === "term_write" && /^(claude|codex|opencode)\b/.test(String(e.args.data)),
        ).length,
    );
  expect(await typed()).toBe(0);
  await card.getByRole("button", { name: "Trust this folder" }).click();
  // The decision lands (fixture answers "trusted"): the card leaves and the
  // held launch goes out.
  await expect(card).toHaveCount(0);
  await expect.poll(typed, { timeout: 5000 }).toBeGreaterThan(0);
});

test("a session started from another destination lands on Sessions", async ({ page }) => {
  await openV2(page, "app-v2--inbox");
  const shell = page.getByTestId("shell-v2");
  await expect(shell).toHaveAttribute("data-destination", "inbox");
  // The same chooser the "+" opens, not a session nobody chose the agent,
  // model or folder for; Enter is "what I used last".
  const before = await page.evaluate(() => window.__agentConsole.state().sessions.length);
  await page.getByRole("button", { name: "New session" }).first().click();
  await expect(shell).toHaveAttribute("data-destination", "sessions");
  await expect(page.getByTestId("session-chooser")).toBeVisible();
  expect(await page.evaluate(() => window.__agentConsole.state().sessions.length)).toBe(before);
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => page.evaluate(() => window.__agentConsole.state().sessions.length))
    .toBe(before + 1);
  await expect(page.getByTestId("conversation")).toBeVisible();
});

test("U1: Ctrl+1/2/3 and the palette's tabs bring Sessions up from another destination", async ({
  page,
}) => {
  await openV2(page, "app-v2--inbox");
  const shell = page.getByTestId("shell-v2");
  await expect(shell).toHaveAttribute("data-destination", "inbox");
  await page.locator("body").click({ position: { x: 5, y: 400 } });
  await page.keyboard.press("Control+2");
  await expect(shell).toHaveAttribute("data-destination", "sessions");
  await page.getByTestId("rail-proof").click();
  await expect(shell).toHaveAttribute("data-destination", "proof");
  expect(await page.evaluate(() => window.__agentConsole.invoke("nav.terminal"))).toBe(true);
  await expect(shell).toHaveAttribute("data-destination", "sessions");
  // The destinations themselves are actions now.
  expect(await page.evaluate(() => window.__agentConsole.invoke("nav.inbox"))).toBe(true);
  await expect(shell).toHaveAttribute("data-destination", "inbox");
  expect(await page.evaluate(() => window.__agentConsole.invoke("nav.turns"))).toBe(true);
  await expect(shell).toHaveAttribute("data-destination", "proof");
  expect(await page.evaluate(() => window.__agentConsole.invoke("nav.sessions"))).toBe(true);
  await expect(shell).toHaveAttribute("data-destination", "sessions");
});

test("U1: on a narrow window the chooser is on screen however it was left", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 700 });
  await openV2(page, "app-v2--sessions");
  await page.locator("body").click({ position: { x: 5, y: 400 } });
  await page.keyboard.press("Control+t");
  await expect(page.getByTestId("session-chooser")).toBeVisible();
  // Leave without cancelling it, then ask again from the Inbox.
  await page.getByTestId("rail-inbox").click();
  await page.getByRole("button", { name: "New session" }).first().click();
  await expect(page.getByTestId("shell-v2")).toHaveAttribute("data-destination", "sessions");
  await expect(page.getByTestId("session-chooser")).toBeVisible();
});

test("U1: Ctrl+K puts the cursor in the prompt, from any destination", async ({ page }) => {
  await openV2(page, "app-v2--sessions");
  await page.getByTestId("rail-inbox").click();
  await page.locator("body").click({ position: { x: 5, y: 400 } });
  await page.keyboard.press("Control+k");
  await expect(page.getByTestId("shell-v2")).toHaveAttribute("data-destination", "sessions");
  await expect(page.getByLabel("Prompt for the agent")).toBeFocused();
});

test("U1: the shortcuts dialog says what Ctrl+Enter does in the prompt", async ({ page }) => {
  await openV2(page, "app-v2--sessions");
  await page.locator("body").click({ position: { x: 5, y: 400 } });
  await page.keyboard.press("Control+/");
  const dialog = page.getByRole("dialog", { name: "Keyboard Shortcuts" });
  await expect(dialog).toContainText("Queue the prompt for when the turn ends");
  await expect(dialog).toContainText("Put the cursor in the prompt");
});

test("F3: the trust question, a login ask and a missing CLI surface as cards with a way in", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  // The fixture terminal has spawned and its banner is in: the output
  // listener is wired before the spec starts feeding it (on a slow runner
  // the first chunks otherwise raced the spawn).
  await expect(page.getByTestId("terminal-drawer")).toContainText("Welcome back", {
    timeout: 10_000,
  });
  // The banner is not the last thing the terminal does on its own: about
  // 600 ms after the spawn it types the agent launch, and a launch starts a
  // new boot, which resets the session's signals (markBooting). A question
  // fed before that point raises its card and loses it when the launch
  // lands, which is what failed on loaded runners: the trust card gone
  // before its button was clicked, or the login card never found. Feed the
  // terminal only once the launch is out.
  await expect.poll(() => launchesTyped(page), { timeout: 10_000 }).toBeGreaterThan(0);
  // The story's drawer is open by default; hide it so the cards' CTA is tested.
  await page.keyboard.press("Control+`");
  await expect(page.getByTestId("terminal-drawer")).not.toHaveAttribute("data-open", "true");

  await termOut(
    page,
    "term-sess-auth",
    "\x1b[1mQuick safety check:\x1b[0m Is this a project you created or one you trust?\r\n",
  );
  const trust = page.getByTestId("card-trust");
  await expect(trust).toContainText("trust this folder");
  await trust.getByRole("button", { name: "Answer in the terminal" }).click();
  await expect(page.getByTestId("terminal-drawer")).toHaveAttribute("data-open", "true");
  // The CLI comes up: the question is behind us.
  await termOut(page, "term-sess-auth", "✻ Welcome to Claude Code\r\n❯ ");
  await expect(trust).toHaveCount(0);

  await termOut(page, "term-sess-auth", "Please run /login to continue\r\n");
  await expect(page.getByTestId("card-login")).toContainText("log in");
  await expect(
    page.getByTestId("card-login").getByRole("button", { name: "Log in" }),
  ).toBeVisible();

  await termOut(page, "term-sess-auth", "bash: claude: command not found\r\n");
  await expect(page.getByTestId("card-notfound")).toContainText("not installed");
  await page.getByTestId("card-notfound").getByRole("button", { name: "Open setup" }).click();
  await expect(page.getByText("Welcome to Agent Console")).toBeVisible();
});

test("F5: the agent's words stream into the live turn before it closes, as real markdown", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  await expect(page.getByTestId("live-status")).toContainText("Working…");
  // The conversation asked the Rust side to follow this session's transcript.
  const watched = await page.evaluate(() => {
    const log = (
      window as unknown as {
        __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
      }
    ).__fixtures.invokeLog;
    return log.find((e) => e.cmd === "transcript_watch")?.args;
  });
  expect(watched).toEqual({ sessionId: "0f2c1e4a-9b7d-4c1e-8a2f-5d6e7f8a9b0c", engine: "claude" });
  const emit = (items: unknown[]) =>
    page.evaluate(
      (payload) =>
        (
          window as unknown as { __fixtures: { emit: (n: string, p: unknown) => Promise<void> } }
        ).__fixtures.emit("transcript://delta", payload),
      {
        sessionId: "0f2c1e4a-9b7d-4c1e-8a2f-5d6e7f8a9b0c",
        engine: "claude",
        backfill: false,
        items,
      },
    );
  // A tool call with no result yet: the turn says what is running.
  await emit([
    { kind: "tool_use", id: "t1", ts: Date.now(), name: "Bash", input: "npm test -- --run" },
  ]);
  await expect(page.getByTestId("live-status")).toContainText("Running Bash");
  await expect(page.getByTestId("live-status")).toContainText("npm test -- --run");
  // The agent writes: its paragraph appears while the turn is still open.
  await emit([
    { kind: "tool_result", id: "t1", ts: Date.now(), ok: true },
    {
      kind: "text",
      id: "a1",
      ts: Date.now(),
      text: "The **auth** test passes now. See [src/auth.ts](src/auth.ts).\n\n| file | status |\n|---|---|\n| auth.ts | ok |\n\n```ts\nconst ok = true;\n```\n\n<img src=x onerror=alert(1)>",
    },
  ]);
  const live = page.getByTestId("turn").last();
  const agent = live.getByTestId("agent-block");
  await expect(agent).toContainText("Agent");
  await expect(agent.locator("strong")).toHaveText("auth");
  await expect(agent.getByTestId("md-table")).toBeVisible();
  await expect(agent.getByTestId("code-fence")).toHaveAttribute("data-lang", "ts");
  await expect(agent.getByTestId("md-path")).toHaveText("src/auth.ts");
  // 0 HTML from the model: the tag is text, not an element.
  await expect(agent.locator("img")).toHaveCount(0);
  await expect(agent).toContainText("<img src=x onerror=alert(1)>");
  // Still live: no turn_end, no proof line, labels on both sides.
  await expect(live).toHaveAttribute("data-live", "true");
  await expect(live.getByTestId("proof-block")).toHaveCount(0);
  await expect(live.getByTestId("you-block")).toContainText("You");
  await expect(page.getByTestId("live-status")).toContainText("Working…");
  // The path opens Changes.
  await agent.getByTestId("md-path").click();
  await expect(page.getByRole("tab", { name: /Changes/ })).toHaveAttribute("aria-selected", "true");
});

test("F3: an approval of this session sits inline in its conversation and the turn says so", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  await expect(page.getByTestId("live-status")).toContainText("Working…");
  await page.evaluate(() =>
    (
      window as unknown as { __fixtures: { emit: (n: string, p: unknown) => Promise<void> } }
    ).__fixtures.emit("approval://request", {
      id: "apr-7001",
      ts: Date.now(),
      sessionDir: "/home/demo/.claude",
      cwd: "/home/demo/code/demo-playground",
      tool: "Bash",
      input: { command: "npm test -- --run", description: "Run the tests" },
      termId: "sess-auth",
      source: "permission_request",
    }),
  );
  // Inline, in the thread; the live turn is waiting, not working; no modal.
  const card = page.getByTestId("inline-approvals").locator("[data-testid='decision-apr-7001']");
  await expect(card).toBeVisible();
  await expect(page.getByTestId("live-status")).toContainText("Waiting for your approval");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The session's row says why it needs you: the tool, not its command line.
  const row = page.getByTestId("session-sess-auth");
  await expect(row).toHaveAttribute("data-state", "needs-you");
  await expect(row.getByTestId("session-line")).toHaveText("Approve · Bash");
  await expect(row).not.toContainText("npm test");
  await card.getByRole("button", { name: "Approve once" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("live-status")).toContainText("Working…");
  await expect(row.getByTestId("session-line")).toHaveText("2 tool calls · last Edit");
  const decided = await page.evaluate(() => {
    const log = (
      window as unknown as {
        __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
      }
    ).__fixtures.invokeLog;
    return log.find((l) => l.cmd === "approval_respond" && l.args.id === "apr-7001")?.args;
  });
  expect(decided).toMatchObject({ decision: "allow" });
});

test("F3: a boot that drags on lets the human say the CLI is up", async ({ page }) => {
  await openV2(page, "app-v2--sessions-booting");
  await expect(page.getByTestId("card-boot")).toContainText("Launching");
  await expect(page.getByTestId("card-boot-ready")).toHaveCount(0);
  // No banner ever arrives (the CLI changed its text): after a few seconds
  // the card offers the way out, and taking it ends the wait.
  const ready = page.getByTestId("card-boot-ready");
  await expect(ready).toBeVisible({ timeout: 15_000 });
  await ready.click();
  await expect(page.getByTestId("card-boot")).toHaveCount(0);
});

test("F3: while the CLI boots, the thread says so and the composer queues instead of typing", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions-booting");
  await expect(page.getByTestId("card-boot")).toContainText("Launching");
  await page.evaluate(() => {
    const w = window as unknown as { __termInputs: { data: string }[] };
    w.__termInputs = [];
    window.addEventListener("ac:term-input", (e) =>
      w.__termInputs.push((e as CustomEvent<{ data: string }>).detail),
    );
  });
  const prompt = page.getByLabel("Prompt for the agent");
  await prompt.fill("Start by running the tests");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("prompt-queue")).toContainText("Start by running the tests");
  expect(
    await page.evaluate(
      () => (window as unknown as { __termInputs: unknown[] }).__termInputs.length,
    ),
  ).toBe(0);
  // The prompt comes up: the card goes and the queued prompt goes out.
  await termOut(page, "term-sess-auth", "\x1b[38;5;215m✻ Welcome to Claude Code\x1b[0m\r\n❯ ");
  await expect(page.getByTestId("card-boot")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __termInputs: { data: string }[] }).__termInputs.map((d) => d.data),
      ),
    )
    .toEqual(["Start by running the tests", "\r"]);
});

test("F4: coming back — a click opens a stopped session to be read, Resume starts it", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions-all-stopped");
  // Every session stopped; nothing remembered yet → nothing selected.
  await expect(page.getByTestId("resume-banner")).toHaveCount(0);
  const spawns = () =>
    page.evaluate(
      () =>
        (
          window as unknown as { __fixtures: { invokeLog: { cmd: string }[] } }
        ).__fixtures.invokeLog.filter((l) => l.cmd === "term_spawn").length,
    );
  // Nothing is live: the Stopped group is open without being asked.
  await expect(page.getByTestId("sessions-stopped-toggle")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  const stopped = page.getByTestId("sessions-list").getByText("fix auth test");
  await stopped.click();
  // Selected, not started: its history is there and no process was launched.
  await expect(page.getByTestId("turn")).toHaveCount(3);
  await expect(page.getByTestId("resume-banner")).toBeVisible();
  await expect(page.getByTestId("session-sess-auth")).toHaveAttribute("data-state", "stopped");
  expect(await spawns()).toBe(0);
  // Resume is the one gesture that spawns the PTY.
  await page.getByRole("button", { name: "Resume session" }).click();
  await expect.poll(spawns).toBeGreaterThan(0);
  await expect(page.getByTestId("turn")).toHaveCount(3);
  await expect(page.getByTestId("resume-banner")).toHaveCount(0);
  // The choice is remembered for the next launch.
  const remembered = await page.evaluate(() =>
    localStorage.getItem("agent-console:active-session:/home/demo/code/demo-playground"),
  );
  expect(remembered).toBe("sess-auth");
});

test("F4: the composer on a stopped session resumes it and the prompt goes out when the CLI is up", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions-all-stopped");
  await page.evaluate(() => {
    (window as unknown as { __activate: () => void }).__activate = () => undefined;
    const w = window as unknown as { __termInputs: { data: string }[] };
    w.__termInputs = [];
    window.addEventListener("ac:term-input", (e) =>
      w.__termInputs.push((e as CustomEvent<{ data: string }>).detail),
    );
  });
  // A row click selects without resuming: the "stopped, selected" state the
  // user comes back to.
  await page.getByTestId("sessions-list").getByText("retry path regression").click();
  await expect(page.getByTestId("resume-banner")).toBeVisible();
  // One Resume on screen: the drawer keeps its own only while the
  // conversation is hidden (chat collapsed, focus mode).
  await expect(page.getByRole("button", { name: "Resume session" })).toHaveCount(1);
  await page.getByTestId("toggle-focus").click();
  await expect(
    page.getByRole("button", { name: "Resume session" }).filter({ visible: true }),
  ).toHaveCount(1);
  await expect(page.getByTestId("drawer-resume")).toBeVisible();
  await page.getByTestId("toggle-focus").click();
  await expect(page.getByTestId("drawer-resume")).toHaveCount(0);
  // On Changes the conversation's banner is not on screen: the drawer's is.
  await page.getByRole("tab", { name: /Changes/ }).click();
  await expect(page.getByTestId("drawer-resume")).toBeVisible();
  await page.getByRole("tab", { name: "Conversation" }).click();
  await expect(page.getByTestId("drawer-resume")).toHaveCount(0);
  const prompt = page.getByLabel("Prompt for the agent");
  await expect(prompt).toHaveAttribute("placeholder", /resumes the session/);
  await prompt.fill("Pick up where we left off");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("prompt-queue")).toContainText("Pick up where we left off");
  // The CLI comes back (the fixture's banner) and the prompt goes out on its own.
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __termInputs: { data: string }[] }).__termInputs.map((d) => d.data),
      ),
    )
    .toEqual(["Pick up where we left off", "\r"]);
  await expect(page.getByTestId("resume-banner")).toHaveCount(0);
});

test("F4: first launch with nothing to decide lands in Sessions", async ({ page }) => {
  await openV2(page, "app-v2--landing-fresh");
  await expect(page.getByTestId("shell-v2")).toHaveAttribute("data-destination", "sessions");
});

test("F4: the + and Ctrl+T open the same chooser; Enter starts with the last agent", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  await page.getByTestId("sessions-new").click();
  await expect(page.getByTestId("session-chooser")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("session-chooser")).toHaveCount(0);
  // Ctrl+T from anywhere outside a field or the terminal.
  await page.getByTestId("rail-inbox").click();
  await page.locator("body").click({ position: { x: 5, y: 400 } });
  await page.keyboard.press("Control+t");
  await expect(page.getByTestId("shell-v2")).toHaveAttribute("data-destination", "sessions");
  await expect(page.getByTestId("session-chooser")).toBeVisible();
  const before = await page.evaluate(() => window.__agentConsole.state().sessions.length);
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => page.evaluate(() => window.__agentConsole.state().sessions.length))
    .toBe(before + 1);
  await expect(page.getByTestId("session-chooser")).toHaveCount(0);
});

test("focus mode: Ctrl+Shift+F leaves the terminal alone; the pill, the strip and the palette leave it", async ({
  page,
}) => {
  await openV2(page, "app-v2--inbox");
  await page.locator("body").click({ position: { x: 5, y: 400 } });
  await page.keyboard.press("Control+Shift+f");
  const shell = page.getByTestId("shell-v2");
  await expect(shell).toHaveAttribute("data-focus", "true");
  await expect(shell).toHaveAttribute("data-destination", "sessions");
  await expect(page.getByTestId("rail")).toBeHidden();
  await expect(page.getByTestId("sessions-list")).toBeHidden();
  await expect(page.getByTestId("inspector")).toBeHidden();
  await expect(page.getByTestId("conversation")).toBeHidden();
  await expect(page.getByTestId("terminal-drawer")).toHaveAttribute("data-full", "true");
  await expect(page.getByTestId("terminal-drawer")).toBeVisible();
  // Nothing but the status bar around the terminal: the drawer spans the shell.
  const shellBox = (await shell.boundingBox())!;
  const drawerBox = (await page.getByTestId("terminal-drawer").boundingBox())!;
  expect(drawerBox.height).toBeGreaterThan(shellBox.height * 0.9);
  expect(drawerBox.width).toBeGreaterThan(shellBox.width * 0.98);

  await page.getByTestId("exit-focus").click();
  await expect(shell).not.toHaveAttribute("data-focus", "true");
  await expect(page.getByTestId("rail")).toBeVisible();
  await expect(page.getByTestId("conversation")).toBeVisible();

  // The strip button and the action contract are the other ways in and out.
  await page.getByTestId("toggle-focus").click();
  await expect(shell).toHaveAttribute("data-focus", "true");
  expect(await page.evaluate(() => window.__agentConsole.invoke("ui.focus_mode"))).toBe(true);
  await expect(shell).not.toHaveAttribute("data-focus", "true");
});

test("v2 parity: the terminal survives a trip to the Inbox", async ({ page }) => {
  await openV2(page, "app-v2--sessions-drawer-open");
  const drawer = page.getByTestId("terminal-drawer");
  await expect(drawer).toBeVisible();
  const xtermBefore = await page.locator(".xterm").count();
  expect(xtermBefore).toBeGreaterThan(0);

  await page.getByTestId("rail-inbox").click();
  await expect(page.getByTestId("inbox")).toBeVisible();
  // Hidden, not unmounted: the same xterm instances are still in the DOM.
  await expect(page.getByTestId("zone-sessions")).toBeHidden();
  await expect(drawer).toBeAttached();
  expect(await page.locator(".xterm").count()).toBe(xtermBefore);

  await page.getByTestId("rail-sessions").click();
  await expect(drawer).toBeVisible();
});

test("v2 parity: below 900 px the side columns collapse, the list can be summoned", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  await expect(page.getByTestId("inspector")).toBeVisible();
  await page.setViewportSize({ width: 860, height: 720 });
  const shell = page.getByTestId("shell-v2");
  await expect(shell).toHaveAttribute("data-narrow", "true");
  await expect(page.getByTestId("inspector")).toBeHidden();
  await expect(page.getByTestId("sessions-list")).toBeHidden();
  await fire(page, "ac:toggle-sidebar");
  await expect(page.getByTestId("sessions-list")).toBeVisible();
  await fire(page, "ac:toggle-sidebar");
  await expect(page.getByTestId("sessions-list")).toBeHidden();
  // The rail is the way in: a destination click opens its list, a second
  // click on the same destination hides it, the Inbox has none.
  await page.getByTestId("rail-work").click();
  await expect(page.getByTestId("list-pane")).toBeVisible();
  await expect(page.getByTestId("list-pane")).toContainText("Jobs");
  await page.getByTestId("rail-work").click();
  await expect(page.getByTestId("list-pane")).toBeHidden();
  await page.getByTestId("rail-sessions").click();
  await expect(page.getByTestId("sessions-list")).toBeVisible();
  await page.getByTestId("rail-inbox").click();
  await expect(page.getByTestId("list-pane")).toBeHidden();
  await page.getByTestId("rail-sessions").click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(shell).not.toHaveAttribute("data-narrow", "true");
  await expect(page.getByTestId("inspector")).toBeVisible();
});

test("SALAS: a room picks what its agents may do; a workspace of repos can still branch", async ({
  page,
}) => {
  await openV2(page, "app-v2--work-room-workspace");
  const modes = page.getByTestId("rt-modes");
  await expect(modes).toBeVisible();
  await expect(page.getByTestId("rt-mode-converse").getByRole("radio")).toBeChecked();
  // Acting needs no repo and says what it opens.
  await page.getByTestId("rt-mode-act").getByRole("radio").check();
  await expect(page.getByTestId("rt-mode-act")).toContainText("MCP servers");
  await expect(page.getByTestId("rt-repo-pick")).toHaveCount(0);
  // Branching in a folder that is not a repo asks which nested repo to use.
  await page.getByTestId("rt-mode-branch").getByRole("radio").check();
  const pick = page.getByTestId("rt-repo-pick");
  await expect(pick).toBeVisible();
  await expect(pick.locator("option")).toHaveCount(3);
  await pick.locator("select").selectOption({ label: "api · main" });
  await expect(page.getByTestId("rt-fanout-toggle")).toBeVisible();
});

test("v2 parity: saved rooms live under Work and open the Room panel", async ({ page }) => {
  await openV2(page, "app-v2--work-jobs");
  const rooms = page.getByTestId("saved-rooms");
  await expect(rooms).toBeVisible();
  await rooms.locator(".session-row").first().click();
  await expect(page.getByTestId("center-panel")).toContainText("Room");
});

test("v2 parity: the inspector is drag-resizable and the width persists", async ({ page }) => {
  await openV2(page, "app-v2--sessions");
  const handle = page.getByTestId("resize-inspector");
  await expect(handle).toBeVisible();
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 100, y, { steps: 5 });
  await page.mouse.up();
  const width = await page.evaluate(
    () => JSON.parse(localStorage.getItem("agent-console:shell-v2") ?? "{}").inspectorWidth,
  );
  expect(width).toBeGreaterThanOrEqual(450);
  const cols = await page
    .getByTestId("shell-v2")
    .evaluate((el) => getComputedStyle(el).gridTemplateColumns);
  expect(cols).toContain(`${width}px`);
  // Double-click resets to the default.
  await handle.dblclick();
  const reset = await page.evaluate(
    () => JSON.parse(localStorage.getItem("agent-console:shell-v2") ?? "{}").inspectorWidth,
  );
  expect(reset).toBe(360);
});

test("v2 parity: onboarding is folded into the Inbox", async ({ page }) => {
  await openV2(page, "app-v2--inbox-onboarding-hint");
  const hint = page.getByTestId("onboarding-hint");
  await expect(hint).toContainText(/getting-started step/);
  await hint.getByRole("button", { name: "Open guide" }).click();
  await expect(page.getByText(/getting started/i).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await hint.getByRole("button", { name: "Don't show again" }).click();
  await expect(hint).toBeHidden();
});

test("D12 harness lab: declared metric, lineage, and a run the human merges", async ({ page }) => {
  await openV2(page, "app-v2--panel-learning");
  const lab = page.getByTestId("harness-lab");
  await expect(lab).toContainText("heldout_pass_rate");
  await expect(page.getByTestId("lab-stats")).toContainText(
    "2 experiments · 1 kept · 2 without touching the evaluator",
  );
  // Lineage and the PR link of the kept experiment are visible; nothing merges here.
  await expect(page.getByTestId("lab-experiments")).toContainText("↳ hx-1792000000-001");
  await expect(page.getByTestId("lab-experiments").getByRole("button", { name: "PR" })).toHaveCount(
    1,
  );
  await expect(lab.getByRole("button", { name: /merge/i })).toHaveCount(0);
  // Hidden tasks are edited only here (outside the repo).
  await lab.getByRole("button", { name: /edit hidden tasks/ }).click();
  await expect(page.getByTestId("lab-heldout")).toContainText("the agent never reads them");
  // Run now goes through the backend command.
  await lab.getByRole("button", { name: "Run experiment" }).click();
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const log = (
          window as unknown as {
            __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
          }
        ).__fixtures.invokeLog;
        return log.some((l) => l.cmd === "harness_lab_run");
      }),
    )
    .toBe(true);
});

/// CHAT-2026-10 F1: the sidebar reads at thirty sessions. The name keeps the
/// row's width (actions live out of flow), rows carry no button chrome, each
/// group is newest-activity first, "working" belongs to the terminal that
/// earned it, and the rail badge counts what needs the human, not what is live.
test("F1 sidebar: names keep their width, rows are flat, recency orders, ✻ stays put", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(1792245600000));
  await openV2(page, "app-v2--sessions-many");
  const list = page.getByTestId("sessions-list");
  const names = list.getByTestId("session-name");
  // 22 stopped with 8 live: the group folds on its own, so what runs is not
  // pushed off screen. The header still counts them and says how recent.
  const fold = page.getByTestId("sessions-stopped-toggle");
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(fold).toContainText("Stopped22");
  await expect(fold).toContainText("last ");
  await expect(names).toHaveCount(8);
  await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded", "true");
  await expect(names).toHaveCount(30);
  // The choice is the human's from here on, and it is remembered.
  expect(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem("agent-console:shell-v2") ?? "{}").stoppedOpen,
    ),
  ).toBe(true);
  // One action per row, in its own slot beside the name.
  await expect(
    page.getByTestId("session-sess-m09").getByTestId("session-actions").getByRole("button"),
  ).toHaveCount(1);
  for (const box of await names.evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().width),
  )) {
    expect(box).toBeGreaterThanOrEqual(150);
  }
  const row = page.locator("[data-testid='session-sess-m09'] > button");
  await expect(row).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(row).toHaveCSS("border-top-width", "0px");
  // The team jobs under the sessions are rows too, not cards: no border and
  // no fill of their own (the bare `button` rule painted both).
  const job = page.locator("[data-testid^='team-job-']").first();
  await expect(job).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(job).toHaveCSS("border-top-width", "0px");
  // A session with no branch and no PR takes two lines: its name with its
  // age, then who runs it and what it is at.
  const plain = page.getByTestId("session-sess-m04");
  const nameBox = await plain.getByTestId("session-name").boundingBox();
  const whereBox = await plain.getByTestId("session-where").boundingBox();
  const lineBox = await plain.getByTestId("session-line").boundingBox();
  expect(Math.abs(whereBox!.y - lineBox!.y)).toBeLessThan(2);
  expect(whereBox!.y).toBeGreaterThan(nameBox!.y + nameBox!.height - 2);

  // Groups: 1–3 working (open turn), 4–8 ready (their turn closed), the rest
  // stopped; nothing is idle (every live one has a turn) — and each
  // group newest first, by (k · 7) mod 30 slots ago.
  const ids = (state: string) =>
    page
      .locator(`[data-testid='sessions-${state}'] [data-testid^='session-sess-']`)
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")!.slice(8)));
  const order = (ks: number[]) =>
    [...ks]
      .sort((a, b) => ((a * 7) % 30) - ((b * 7) % 30))
      .map((k) => `sess-m${String(k).padStart(2, "0")}`);
  expect(await ids("working")).toEqual(order([1, 2, 3]));
  expect(await ids("stopped")).toEqual(order(Array.from({ length: 22 }, (_, i) => i + 9)));
  await expect(
    page.locator("[data-testid='sessions-done'] [data-testid^='session-sess-']"),
  ).toHaveCount(5);
  await expect(page.getByTestId("sessions-idle")).toHaveCount(0);
  // A ready row says what its turn left.
  await expect(page.getByTestId("session-sess-m04").getByTestId("session-line")).toContainText(
    "Done with",
  );

  // The rail counts "needs you", not "live": eight live sessions, no badge.
  await expect(page.getByTestId("rail-sessions")).toHaveAttribute("aria-label", "Sessions");
  await expect(list).toContainText("Sessions8");

  // A hook event names its terminal: ✻ lands on that row and stays there
  // when another row is clicked.
  await page.evaluate(() =>
    (
      window as unknown as { __fixtures: { emit: (n: string, p: unknown) => Promise<void> } }
    ).__fixtures.emit("hook://user_prompt", {
      type: "user_prompt",
      ts: Date.now(),
      prompt: "Carry on",
      termId: "sess-m05",
    }),
  );
  await expect(page.getByTestId("session-sess-m05")).toHaveAttribute("data-state", "working");
  await page.getByTestId("session-sess-m06").getByRole("button").first().click();
  await expect(page.locator("[data-testid='session-sess-m06'] > button").first()).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(page.getByTestId("session-sess-m05")).toHaveAttribute("data-state", "working");
  await expect(page.getByTestId("session-sess-m06")).toHaveAttribute("data-state", "done");
});

test("sidebar filter: name, branch or engine; / goes to it, folds give way, Enter opens without starting", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(1792245600000));
  await openV2(page, "app-v2--sessions-many");
  const list = page.getByTestId("sessions-list");
  const filter = page.getByTestId("sessions-filter");
  const names = list.getByTestId("session-name");
  // Folded: the eight live ones.
  await expect(names).toHaveCount(8);
  await expect(page.getByTestId("sessions-keys")).toContainText("/ filter");
  // "/" from a row goes to the filter.
  await list.locator("[data-session-row][tabindex='0']").focus();
  await page.keyboard.press("/");
  await expect(filter).toBeFocused();
  await expect(filter).toHaveValue("");
  // By engine: the seven Codex sessions, the five stopped ones included —
  // while filtering the fold does not hide a match.
  await page.keyboard.type("codex");
  await expect(names).toHaveCount(7);
  await expect(page.getByTestId("sessions-stopped-toggle")).toHaveCount(0);
  await expect(list.getByTestId("session-where").first()).toContainText("Codex");
  // Every word must match: one Codex session is about the auth test.
  await page.keyboard.type(" AUTH");
  await expect(names).toHaveText(["fix auth test (16)"]);
  // Enter opens the first match: selected, and no process is started (the
  // eight live sessions spawned theirs when the story opened).
  const spawns = () =>
    page.evaluate(
      () =>
        (
          window as unknown as { __fixtures: { invokeLog: { cmd: string }[] } }
        ).__fixtures.invokeLog.filter((l) => l.cmd === "term_spawn").length,
    );
  const before = await spawns();
  await page.keyboard.press("Enter");
  const row = page.getByTestId("session-sess-m16");
  await expect(row.locator("[data-session-row]")).toHaveAttribute("aria-current", "true");
  await expect(row).toHaveAttribute("data-state", "stopped");
  expect(await spawns()).toBe(before);
  // By branch.
  await filter.fill("number-27");
  await expect(names).toHaveCount(1);
  await expect(page.getByTestId("session-sess-m27")).toBeVisible();
  // Nothing matches: it says so and offers the way out.
  await filter.fill("zzz");
  await expect(names).toHaveCount(0);
  await expect(page.getByTestId("sessions-no-match")).toContainText("No session matches “zzz”");
  await page.getByRole("button", { name: "Clear filter" }).click();
  await expect(filter).toHaveValue("");
  await expect(filter).toBeFocused();
  // Back to the folded list — plus the stopped session that is now open.
  await expect(names).toHaveCount(9);
  // Escape: first empties the field, then goes back to the list.
  await page.keyboard.type("shell");
  await page.keyboard.press("Escape");
  await expect(filter).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(row.locator("[data-session-row]")).toBeFocused();
});

test("History: a session comes back to the list stopped — by a click or by the filter's Enter — and nothing starts", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  const list = page.getByTestId("sessions-list");
  const filter = page.getByTestId("sessions-filter");
  const retry = page.getByTestId("session-sess-retry");
  const spawns = () =>
    page.evaluate(
      () =>
        (
          window as unknown as { __fixtures: { invokeLog: { cmd: string }[] } }
        ).__fixtures.invokeLog.filter((l) => l.cmd === "term_spawn").length,
    );
  const archiveRetry = async () => {
    await retry.hover();
    await retry.getByTestId("session-menu").click();
    await page.getByRole("menuitem", { name: "Archive" }).click();
    await expect(page.getByTestId("sessions-stopped")).toHaveCount(0);
    await expect(page.getByTestId("sessions-history-toggle")).toContainText("History1");
  };
  const before = await spawns();

  // A click on the row in History.
  await archiveRetry();
  await page.getByTestId("sessions-history-toggle").click();
  await retry.locator("[data-session-row]").click();
  await expect(
    page.getByTestId("sessions-stopped").getByTestId("session-sess-retry"),
  ).toBeVisible();
  await expect(retry.locator("[data-session-row]")).toHaveAttribute("aria-current", "true");
  await expect(retry).toHaveAttribute("data-state", "stopped");
  await expect(page.getByTestId("resume-banner")).toBeVisible();
  await expect(page.getByTestId("sessions-history-toggle")).toHaveCount(0);

  // The filter's Enter, when the only match is in History.
  await page.getByTestId("session-sess-auth").locator("[data-session-row]").click();
  await archiveRetry();
  await filter.fill("retry");
  await expect(list.getByTestId("session-name")).toHaveText(["retry path regression"]);
  await filter.press("Enter");
  await filter.fill("");
  await expect(
    page.getByTestId("sessions-stopped").getByTestId("session-sess-retry"),
  ).toBeVisible();
  await expect(retry.locator("[data-session-row]")).toHaveAttribute("aria-current", "true");
  await expect(retry).toHaveAttribute("data-state", "stopped");
  expect(await spawns()).toBe(before);
});

test("session.filter: the action brings Sessions up with the cursor in the filter", async ({
  page,
}) => {
  await openV2(page, "app-v2--inbox");
  const shell = page.getByTestId("shell-v2");
  await expect(shell).toHaveAttribute("data-destination", "inbox");
  expect(await page.evaluate(() => window.__agentConsole.invoke("session.filter"))).toBe(true);
  await expect(shell).toHaveAttribute("data-destination", "sessions");
  await expect(page.getByTestId("sessions-filter")).toBeFocused();
  // From a narrow window, where the list pane is hidden by default.
  await page.setViewportSize({ width: 820, height: 800 });
  await page.getByTestId("rail-inbox").click();
  await expect(page.getByTestId("sessions-list")).toBeHidden();
  expect(await page.evaluate(() => window.__agentConsole.invoke("session.filter"))).toBe(true);
  await expect(page.getByTestId("sessions-filter")).toBeFocused();
});

// ---- CHAT-2026-10 F2: the chat follows and answers -------------------------

type Fx = {
  __fixtures: {
    setFixture: (c: string, v: unknown) => void;
    emit: (n: string, p: unknown) => Promise<void>;
    getFixture: (c: string) => unknown;
  };
};
/// Append one ledger line for sess-auth and announce it, as the Rust side does.
const appendLedger = (page: Page, line: Record<string, unknown>) =>
  page.evaluate(async (line) => {
    const w = window as unknown as Fx;
    const base = w.__fixtures.getFixture("testigo_list") as { kind: string; termId?: string }[];
    w.__fixtures.setFixture("testigo_list", [...base, line]);
    await w.__fixtures.emit("ledger://appended", {
      projectRoot: "/home/demo/code/demo-playground",
      seq: line.seq,
      kind: line.kind,
      termId: "sess-auth",
    });
  }, line);
const liveTurnId = (page: Page) =>
  page.evaluate(() => {
    const base = (window as unknown as Fx).__fixtures.getFixture("testigo_list") as {
      kind: string;
      termId?: string;
      turnId?: string;
    }[];
    return [...base].reverse().find((e) => e.kind === "prompt" && e.termId === "sess-auth")?.turnId;
  });
const closeLine = (turnId: string | undefined, summary: string, seq = 900) => ({
  seq,
  ts: Date.now(),
  caseId: "case-2026-10-13",
  turnId,
  kind: "turn_end",
  termId: "sess-auth",
  actor: "agent",
  payload: { summary, summaryTruncated: summary.length >= 1000, filesChanged: [] },
  prevHash: "",
  hash: "",
});
const distanceFromEnd = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector("[data-testid='conversation-log']") as HTMLElement;
    return el.scrollHeight - el.scrollTop - el.clientHeight;
  });
const LONG = "The agent wrote a long reply here. ".repeat(40);

test("F2 the conversation follows: a long reply and a send land at the end", async ({ page }) => {
  await openV2(page, "app-v2--sessions");
  expect(await distanceFromEnd(page)).toBeLessThanOrEqual(1);
  await appendLedger(page, closeLine(await liveTurnId(page), LONG));
  await expect(page.getByTestId("conversation")).toContainText("The agent wrote a long reply");
  await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId("new-reply-pill")).toHaveCount(0);
  // The cut summary says where the rest is, and takes you there.
  await page.getByTestId("summary-more").click();
  await expect(page.getByTestId("terminal-drawer")).toHaveAttribute("data-open", "true");
  await page.keyboard.press("Control+`");

  const prompt = page.getByLabel("Prompt for the agent");
  await prompt.fill("And now the changelog");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("pending-prompt")).toContainText("And now the changelog");
  await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
});

test("F2 away from the end, a reply raises a pill and the view stays put", async ({ page }) => {
  await openV2(page, "app-v2--sessions");
  await page.evaluate(() => {
    const el = document.querySelector("[data-testid='conversation-log']") as HTMLElement;
    el.scrollTop = 0;
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => (document.querySelector("[data-testid='conversation-log']") as HTMLElement).scrollTop,
      ),
    )
    .toBe(0);
  await appendLedger(page, closeLine(await liveTurnId(page), LONG));
  await expect(page.getByTestId("new-reply-pill")).toBeVisible();
  expect(
    await page.evaluate(
      () => (document.querySelector("[data-testid='conversation-log']") as HTMLElement).scrollTop,
    ),
  ).toBe(0);
  await page.getByTestId("new-reply-pill").click();
  await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId("new-reply-pill")).toHaveCount(0);
});

test("F2 a prompt on an open turn ends it as interrupted; the new one is live", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  await expect(page.getByTestId("turn")).toHaveCount(3);
  await appendLedger(page, {
    seq: 902,
    ts: Date.now(),
    caseId: "case-2026-10-13",
    turnId: "turn-004",
    kind: "prompt",
    termId: "sess-auth",
    actor: "human",
    payload: { prompt: "Next thing, please" },
    prevHash: "",
    hash: "",
  });
  await expect(page.getByTestId("turn")).toHaveCount(4);
  await expect(page.getByTestId("turn").nth(2)).toContainText("interrupted");
  await expect(page.getByTestId("turn").nth(2)).not.toHaveAttribute("data-live", "true");
  await expect(page.getByTestId("turn").nth(3)).toHaveAttribute("data-live", "true");
  await expect(page.getByTestId("turn").nth(3)).toContainText("Next thing, please");
});

test("F2 Interrupt is taken at its word: the turn reads cut short and the queue goes out", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  await page.evaluate(() => {
    const w = window as unknown as { __termInputs: { data: string }[] };
    w.__termInputs = [];
    window.addEventListener("ac:term-input", (e) =>
      w.__termInputs.push((e as CustomEvent<{ data: string }>).detail),
    );
  });
  const prompt = page.getByLabel("Prompt for the agent");
  await prompt.fill("After that, the docs");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByTestId("prompt-queue")).toContainText("next, when this turn ends");
  await page.getByTestId("interrupt").click();
  await expect(page.getByTestId("interrupt")).toContainText("Stopping…");
  await expect(page.getByTestId("interrupt")).toBeDisabled();
  // Claude sends no close: after the grace the turn reads as cut short, the
  // Interrupt button is gone and the queued prompt goes out on its own.
  await expect(page.getByTestId("turn").last()).toContainText("interrupted", { timeout: 8000 });
  await expect(page.getByTestId("interrupt")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __termInputs: { data: string }[] }).__termInputs.map((d) => d.data),
      ),
    )
    .toEqual(["\x1b", "After that, the docs", "\r"]);
  await expect(page.getByTestId("prompt-queue")).toHaveCount(0);
});

// The doctor's Install opens a terminal. A modal covers the terminal, and
// closing the wizard to reach it marks the wizard done for good: the wizard
// steps aside instead, and a toast that stays brings it back.
const withMissing = (page: Page, missing: string, fixCommand: string) =>
  page.evaluate(
    ([name, cmd]) => {
      const w = window as unknown as {
        __fixtures: {
          getFixture: (c: string) => unknown;
          setFixture: (c: string, v: unknown) => void;
        };
      };
      const base = w.__fixtures.getFixture("preflight_check") as {
        tools: { name: string }[];
        auth: { engine: string }[];
      };
      w.__fixtures.setFixture("preflight_check", {
        tools: base.tools.map((t) =>
          t.name === name
            ? { name, found: false, version: null, fixCommand: cmd, fixNote: null }
            : t,
        ),
        auth: base.auth.filter((a) => a.engine !== name),
      });
    },
    [missing, fixCommand],
  );

test("the setup wizard steps aside for the install terminal and comes back", async ({ page }) => {
  await openV2(page, "app-v2--sessions");
  await withMissing(page, "claude", "curl -fsSL https://claude.ai/install.sh | bash");
  await fire(page, "ac:open-wizard");
  const wizard = page.getByRole("dialog", { name: "Welcome" });
  await wizard.getByRole("button", { name: /Claude Code/ }).click();
  await expect(wizard).toContainText("Step 3 of 4");

  await wizard.getByRole("button", { name: "Install" }).click();
  // Out of the way, with the installer typed in a session that is in front.
  await expect(wizard).toBeHidden();
  await expect(page.getByTestId("sessions-list")).toContainText("install claude");
  const back = page.getByRole("button", { name: "Back to setup" });
  await expect(back).toBeVisible();
  // It stays: an install outlasts a transient toast.
  await page.waitForTimeout(3500);
  await expect(back).toBeVisible();

  await back.click();
  // Same step, same engine: nothing was finished by stepping aside.
  await expect(wizard).toContainText("Step 3 of 4");
  await expect(back).toHaveCount(0);

  // The install finished: the re-check finds the engine and the wizard moves
  // on to the login step. (Stories run with the guide already seen, so that
  // the guide stays shut on a first run is covered by the unit test.)
  await page.evaluate(() => {
    const w = window as unknown as {
      __fixtures: {
        getFixture: (c: string) => unknown;
        setFixture: (c: string, v: unknown) => void;
      };
    };
    const now = w.__fixtures.getFixture("preflight_check") as {
      tools: { name: string }[];
      auth: unknown[];
    };
    w.__fixtures.setFixture("preflight_check", {
      tools: now.tools.map((t) =>
        t.name === "claude"
          ? { name: "claude", found: true, version: "2.1.296", fixCommand: null, fixNote: null }
          : t,
      ),
      auth: [...now.auth, { engine: "claude", loggedIn: false, detail: null }],
    });
  });
  await wizard.getByRole("button", { name: /re-check/ }).click();
  await expect(wizard).toContainText("Step 4 of 4");
  await expect(page.getByRole("dialog")).toHaveCount(1);
});

test("the guide's first path ends at a verified turn and its proof", async ({ page }) => {
  await openV2(page, "app-v2--sessions");
  await fire(page, "ac:open-getting-started");
  const guide = page.getByRole("dialog");
  await expect(guide).toContainText("Your first verified turn");
  // The verdict comes before permissions; the Advisor and skills are no
  // longer on the way to it.
  const text = (await guide.textContent()) ?? "";
  const at = (label: string) => text.indexOf(label);
  expect(at("Get a turn verified")).toBeGreaterThan(at("Send your first prompt"));
  expect(at("See the proof behind it")).toBeGreaterThan(at("Get a turn verified"));
  expect(at("Review your permissions")).toBeGreaterThan(at("See the proof behind it"));
  expect(at("Generate skills with the Advisor")).toBeGreaterThan(at("Optional next steps"));
  // From Sessions, with Turns already the remembered tab, the button still
  // has to take the shell to Proof.
  await guide.getByRole("button", { name: /^Open Proof/ }).click();
  await expect(guide).toBeHidden();
  await expect(page.getByTestId("rail-proof")).toHaveAttribute("aria-current", "page");
});

test("the guide closes when its doctor opens an install terminal", async ({ page }) => {
  await openV2(page, "app-v2--sessions");
  await withMissing(page, "codex", "npm install -g @openai/codex");
  await fire(page, "ac:open-getting-started");
  const guide = page.getByRole("dialog");
  await guide.getByRole("button", { name: "Install" }).click();
  await expect(guide).toBeHidden();
  await expect(page.getByTestId("sessions-list")).toContainText("install codex");
});

test("U2: a new install shows four destinations and the core; Modules brings the rest", async ({
  page,
}) => {
  await openV2(page, "app-v2--new-install");
  const rail = page.getByTestId("rail");
  await expect(rail.getByRole("button")).toHaveCount(4);
  await expect(page.getByTestId("rail-work")).toHaveCount(0);
  // Settings lists the core panels and the way to the rest: at most seven
  // panels plus Modules.
  const panels = page.getByTestId("list-pane").locator('[data-testid^="list-"]');
  expect(await panels.count()).toBeLessThanOrEqual(8);
  await expect(page.getByTestId("list-skills")).toHaveCount(0);
  await page.getByTestId("list-modules").click();
  const dialog = page.getByRole("dialog", { name: "Modules" });
  await expect(dialog).toContainText("Core");
  await expect(dialog).toContainText("Labs");
  await expect(dialog.getByRole("switch", { name: "Notes module" })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await dialog.getByRole("switch", { name: "Notes module" }).click();
  await page.keyboard.press("Escape");
  // Work exists once one of its modules is on, and leaves with the last one.
  await page.getByTestId("rail-work").click();
  await expect(page.getByTestId("list-notes")).toBeVisible();
  await page.evaluate(() => window.__agentConsole.invoke("modules.configure"));
  await page
    .getByRole("dialog", { name: "Modules" })
    .getByRole("switch", { name: "Notes module" })
    .click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("rail-work")).toHaveCount(0);
  // The shell does not rest on a destination with nothing in it: the open
  // panel moves to the first one still on (Proof → Turns).
  await expect(page.getByTestId("shell-v2")).not.toHaveAttribute("data-destination", "work");
});

test("U2: the guide's button switches on the module it points at", async ({ page }) => {
  await openV2(page, "app-v2--new-install");
  await expect(page.getByTestId("list-advisor")).toHaveCount(0);
  await page.evaluate(() => window.__agentConsole.invoke("help.getting_started"));
  await page.getByRole("button", { name: "Open Advisor →" }).click();
  await expect(page.getByTestId("shell-v2")).toHaveAttribute("data-destination", "settings");
  await expect(page.getByTestId("list-advisor")).toBeVisible();
});

test("U2: an install already in use keeps Work and every panel it had", async ({ page }) => {
  await openV2(page, "app-v2--settings-skills");
  await expect(page.getByTestId("rail").getByRole("button")).toHaveCount(5);
  await expect(page.getByTestId("list-skills")).toBeVisible();
  await expect(page.getByTestId("list-modules")).toBeVisible();
});

test("U3: the draft belongs to the session it was written for", async ({ page }) => {
  await openV2(page, "app-v2--sessions");
  const prompt = page.getByLabel("Prompt for the agent");
  await page.getByTestId("session-sess-auth").click();
  await prompt.fill("only for the first agent");
  await page.getByTestId("session-sess-retry").click();
  await expect(prompt).toHaveValue("");
  await prompt.fill("and this for the second");
  await page.getByTestId("session-sess-auth").click();
  await expect(prompt).toHaveValue("only for the first agent");
  await page.getByTestId("session-sess-retry").click();
  await expect(prompt).toHaveValue("and this for the second");
});

test("U3: @ finds a project file and writes its quoted path; Enter picks, it does not send", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  await page.evaluate(() => {
    const w = window as unknown as { __termInputs: { data: string }[] };
    w.__termInputs = [];
    window.addEventListener("ac:term-input", (e) =>
      w.__termInputs.push((e as CustomEvent<{ data: string }>).detail),
    );
  });
  await page.getByTestId("session-sess-auth").click();
  const prompt = page.getByLabel("Prompt for the agent");
  await prompt.click();
  await page.keyboard.type("look at @retry");
  const list = page.getByTestId("composer-suggest");
  await expect(list.getByRole("option")).toHaveCount(2);
  await expect(list.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(list.getByRole("option").nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(prompt).toHaveValue('look at "src/retry.ts" ');
  await expect(list).toHaveCount(0);
  // Nothing went to the terminal: Enter was for the list.
  expect(
    await page.evaluate(
      () => (window as unknown as { __termInputs: unknown[] }).__termInputs.length,
    ),
  ).toBe(0);
  // Esc closes the list and keeps what was typed.
  await page.keyboard.type("@ap");
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(prompt).toHaveValue('look at "src/retry.ts" @ap');
});

test("U3: / lists the installed skills and commands for Claude, and says so for another engine", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  await page.getByTestId("session-sess-auth").click();
  const prompt = page.getByLabel("Prompt for the agent");
  await prompt.click();
  await page.keyboard.type("/rel");
  await expect(page.getByTestId("composer-suggest").getByRole("option")).toContainText([
    "/release-notes",
  ]);
  await page.keyboard.press("Tab");
  await expect(prompt).toHaveValue("/release-notes ");
  // A path is not a command.
  await prompt.fill("");
  await page.keyboard.type("open src/app");
  await expect(page.getByTestId("composer-suggest")).toHaveCount(0);
  // The Codex session: no list, and the reason on screen.
  await page.getByTestId("session-sess-retry").click();
  await prompt.click();
  await page.keyboard.type("/");
  await expect(page.getByTestId("composer-suggest-note")).toContainText("not listed here yet");
  await expect(page.getByTestId("composer-attach")).toBeVisible();
});

test("U3c: mode, model and effort in the composer — each engine its own modes; what waits for a launch is said", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  await page.evaluate(() => {
    const w = window as unknown as { __termInputs: { data: string }[] };
    w.__termInputs = [];
    window.addEventListener("ac:term-input", (e) =>
      w.__termInputs.push((e as CustomEvent<{ data: string }>).detail),
    );
  });
  const typed = () =>
    page.evaluate(() =>
      (window as unknown as { __termInputs: { data: string }[] }).__termInputs.map((d) => d.data),
    );
  // Claude: its four modes, and never one that switches the gates off.
  await page.getByTestId("session-sess-auth").click();
  await page.getByTestId("composer-mode").click();
  const items = page.getByRole("menuitem");
  await expect(items).toHaveText([/Default mode/, /Ask/, /Accept edits/, /Plan/, /Auto/]);
  await expect(page.getByRole("menu")).not.toContainText(/bypass/i);
  await page.keyboard.press("Escape");
  // Effort is a launch flag: picking one never types into the agent.
  await page.getByTestId("composer-effort").click();
  await page.getByRole("menuitem", { name: /high/ }).first().click();
  await expect(page.getByTestId("composer-effort")).toHaveText("high effort");
  expect(await typed()).toEqual([]);
  // The running process does not have it yet, and the row says so. A turn
  // is running in this session, so the relaunch waits for it.
  await expect(page.getByTestId("composer-pending")).toHaveText("New effort: next launch");
  await expect(page.getByTestId("composer-relaunch")).toBeDisabled();
  // Plan has a live input, but not mid-turn: stored for the launch instead.
  await page.getByTestId("composer-mode").click();
  await page.getByRole("menuitem", { name: /Plan/ }).click();
  await expect(page.getByTestId("composer-mode")).toHaveText("Plan");
  await expect(page.getByTestId("composer-pending")).toHaveText("New mode and effort: next launch");
  expect(await typed()).toEqual([]);
  // Reachable and operable by keyboard.
  await page.getByTestId("composer-model").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  // Codex: its permission profiles; effort is its "model" selector. The
  // session is stopped: a click only selects it, so it is resumed first —
  // a mode is typed live only into a running agent.
  await page.getByTestId("session-sess-retry").click();
  await page.getByRole("button", { name: "Resume session" }).click();
  await expect(page.getByTestId("resume-banner")).toHaveCount(0);
  await page.getByTestId("composer-mode").click();
  await expect(page.getByRole("menuitem")).toHaveText([
    /Default mode/,
    /Read only/,
    /Workspace/,
    /Workspace, auto review/,
    /Plan/,
  ]);
  // An idle Codex takes the profile typed, whatever profile it was in.
  await page.getByRole("menuitem", { name: /Read only/ }).click();
  await expect.poll(typed).toEqual(["/permissions :read-only", "\r"]);
  await expect(page.getByTestId("composer-mode")).toHaveText("Read only");
  await expect(page.getByTestId("composer-pending")).toHaveCount(0);
  await expect(page.getByTestId("composer-effort")).toHaveCount(0);
  await expect(page.getByTestId("composer-model")).toHaveAccessibleName(/^Effort:/);
});

test("explain simply: a switch per session in the composer, by keyboard, that types nothing into the agent", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  await page.evaluate(() => {
    const w = window as unknown as { __termInputs: { data: string }[] };
    w.__termInputs = [];
    window.addEventListener("ac:term-input", (e) =>
      w.__termInputs.push((e as CustomEvent<{ data: string }>).detail),
    );
  });
  await page.getByTestId("session-sess-auth").click();
  const explain = page.getByTestId("composer-explain");
  await expect(explain).toHaveAttribute("aria-pressed", "false");
  await explain.focus();
  await page.keyboard.press("Enter");
  await expect(explain).toHaveAttribute("aria-pressed", "true");
  await expect(explain).toHaveText("Explain simply: on");
  // It rides the prompt hook: nothing is typed, nothing waits for a launch.
  expect(
    await page.evaluate(
      () => (window as unknown as { __termInputs: { data: string }[] }).__termInputs.length,
    ),
  ).toBe(0);
  await expect(page.getByTestId("composer-pending")).toHaveCount(0);
  // The choice belongs to the session: another one is still off.
  await page.getByTestId("session-sess-retry").click();
  await expect(page.getByTestId("composer-explain")).toHaveAttribute("aria-pressed", "false");
});

test("composer: one box holds the prompt, its actions and its settings; the text has no border of its own and the box shows the focus", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  const box = page.getByTestId("composer-box");
  const prompt = page.getByLabel("Prompt for the agent");
  for (const inside of [
    prompt,
    box.getByRole("button", { name: /^Send/ }),
    box.getByTestId("composer-mode"),
    box.getByTestId("composer-attach"),
  ]) {
    await expect(inside).toBeVisible();
  }
  const look = () =>
    page.evaluate(() => {
      const b = document.querySelector('[data-testid="composer-box"]')!;
      const t = b.querySelector("textarea")!;
      const cb = getComputedStyle(b);
      const ct = getComputedStyle(t);
      return {
        textBorder: ct.borderTopWidth,
        textOutline: ct.outlineStyle === "none" ? "0px" : ct.outlineWidth,
        boxOutline: cb.outlineStyle === "none" ? "0px" : cb.outlineWidth,
      };
    });
  await page.getByRole("tab", { name: "Conversation" }).focus();
  expect(await look()).toEqual({ textBorder: "0px", textOutline: "0px", boxOutline: "0px" });
  await prompt.focus();
  expect(await look()).toEqual({ textBorder: "0px", textOutline: "0px", boxOutline: "2px" });
});

test("composer: the microphone beside Send dictates into the prompt and never sends; the box grows with the text", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  const prompt = page.getByLabel("Prompt for the agent");
  const mic = page.getByTestId("composer-mic");
  // Voice is off until the human turns it on, and the control says so.
  await expect(mic).toHaveAccessibleName("Turn on voice");
  await page.evaluate(() => {
    const w = window as unknown as { __termInputs: string[] };
    w.__termInputs = [];
    window.addEventListener("ac:term-input", (e) =>
      w.__termInputs.push((e as CustomEvent<{ data: string }>).detail.data),
    );
  });
  // By keyboard: on, then a take.
  await mic.focus();
  await page.keyboard.press("Enter");
  await expect(mic).toHaveAccessibleName("Dictate the prompt");
  await prompt.fill("Fix the retry test");
  const oneLine = (await prompt.boundingBox())!.height;
  await page.evaluate(() =>
    (
      window as unknown as { __fixtures: { setFixture: (c: string, v: unknown) => void } }
    ).__fixtures.setFixture("voice_ptt_stop", "and send it"),
  );
  await mic.focus();
  await page.keyboard.press("Enter");
  await expect(mic).toHaveAccessibleName("Stop and write what I said");
  await expect(page.getByTestId("composer-voice")).toContainText("Listening");
  await page.keyboard.press("Enter");
  // The words wait in the prompt: "send it" is text here, not a command.
  await expect(prompt).toHaveValue("Fix the retry test and send it");
  await expect(page.getByTestId("composer-voice")).toHaveCount(0);
  await expect(mic).toHaveAccessibleName("Dictate the prompt");
  expect(
    await page.evaluate(() => (window as unknown as { __termInputs: string[] }).__termInputs),
  ).toEqual([]);
  // One line for a short prompt; more lines make the box taller, up to a cap.
  expect(oneLine).toBeLessThanOrEqual(40);
  await prompt.fill("one\ntwo\nthree");
  await expect.poll(async () => (await prompt.boundingBox())!.height).toBeGreaterThan(oneLine + 20);
  await prompt.fill(Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n"));
  await expect.poll(async () => (await prompt.boundingBox())!.height).toBeLessThanOrEqual(192);
  await prompt.fill("");
  await expect.poll(async () => (await prompt.boundingBox())!.height).toBe(oneLine);
});

test("composer: its rows fit the centre column — Send, Queue and Interrupt stay reachable at both list widths, for each engine", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions");
  const composer = page.getByTestId("composer");
  const prompt = page.getByLabel("Prompt for the agent");
  // Every button of the composer is whole inside <main>, is what a click at
  // its centre lands on (nothing covers it), and overlaps no other button.
  const fits = async (what: string) => {
    const report = await page.evaluate(() => {
      const main = document.querySelector("main")!.getBoundingClientRect();
      const buttons = [...document.querySelectorAll("[data-testid=composer] button")];
      const boxes = buttons.map((b) => {
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          name: (b.getAttribute("aria-label") ?? b.textContent ?? "").trim(),
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          // A disabled button takes no pointer events: nothing to hit-test.
          covered: !(b as HTMLButtonElement).disabled && !(hit && b.contains(hit)),
        };
      });
      const problems: string[] = [];
      for (const b of boxes) {
        if (b.left < main.left || b.right > main.right)
          problems.push(
            `${b.name}: x ${b.left}..${b.right} outside main ${main.left}..${main.right}`,
          );
        if (b.covered) problems.push(`${b.name}: covered at its centre`);
      }
      boxes.forEach((a, i) =>
        boxes.slice(i + 1).forEach((b) => {
          if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
            problems.push(`${a.name} overlaps ${b.name}`);
        }),
      );
      return { count: boxes.length, problems };
    });
    expect(report.count, what).toBeGreaterThanOrEqual(5);
    expect(report.problems, what).toEqual([]);
    // The box keeps room to write in, and its hint stays on one line: in a
    // narrow column the actions drop under it instead of squeezing it.
    const box = (await prompt.boundingBox())!;
    expect(box.width, `${what}: prompt width`).toBeGreaterThanOrEqual(200);
    if ((await prompt.inputValue()) === "")
      expect(box.height, `${what}: empty prompt height`).toBeLessThanOrEqual(40);
  };
  const dragListTo = async (px: number) => {
    const handle = (await page.getByTestId("resize-list").boundingBox())!;
    const y = handle.y + 100;
    await page.mouse.move(handle.x + 4, y);
    await page.mouse.down();
    // The list starts after the 56 px rail.
    await page.mouse.move(56 + px, y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await page.locator("main").boundingBox())?.x).toBe(56 + px);
  };
  for (const list of [240, 288]) {
    await dragListTo(list);
    await expect(page.getByTestId("inspector")).toBeVisible();
    // Claude, a turn running: the prompt with the microphone, Interrupt,
    // Queue and Send beside it — the fullest line — over terminal, attach,
    // mode, model and effort.
    await page.getByTestId("session-sess-auth").click();
    await prompt.fill("next");
    await expect(page.getByTestId("interrupt")).toBeVisible();
    const send = composer.getByRole("button", { name: /^Send/ });
    const main = (await page.locator("main").boundingBox())!;
    const sendBox = (await send.boundingBox())!;
    expect(sendBox.x + sendBox.width, `Send, list ${list}`).toBeLessThanOrEqual(
      main.x + main.width,
    );
    await fits(`Claude, list ${list}`);
    // With a setting waiting for a launch the row also carries the notice
    // and its Relaunch button.
    await page.getByTestId("composer-effort").click();
    await page.getByRole("menuitem", { name: /high/ }).first().click();
    await expect(page.getByTestId("composer-relaunch")).toBeVisible();
    await fits(`Claude with a pending setting, list ${list}`);
    await page.getByTestId("composer-effort").click();
    await page.getByRole("menuitem", { name: /Default effort/ }).click();
    await expect(page.getByTestId("composer-pending")).toHaveCount(0);
    // Codex: no effort selector, its own row.
    await page.getByTestId("session-sess-retry").click();
    await prompt.fill("next");
    await expect(page.getByTestId("composer-effort")).toHaveCount(0);
    await fits(`Codex, list ${list}`);
  }
  // Send is operable where it is: the click reaches it and the prompt goes.
  await composer.getByRole("button", { name: /^Send/ }).click();
  await expect(prompt).toHaveValue("");
  // Below 900 px the inspector collapses; with the list summoned the centre
  // is narrower than at 1280 and the row still fits.
  await page.setViewportSize({ width: 860, height: 720 });
  await expect(page.getByTestId("shell-v2")).toHaveAttribute("data-narrow", "true");
  await fire(page, "ac:toggle-sidebar");
  await page.getByTestId("session-sess-auth").click();
  await prompt.fill("next");
  await fits("Claude, narrow window with the list open");
});

test("U4b: Agent tasks lists the session's subagents and background commands, read-only", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions-agent-tasks");
  await expect(page.getByRole("tab", { name: "Agent tasks" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const view = page.getByTestId("agent-tasks");
  await expect(view).toBeVisible();
  const subagents = view.getByRole("region", { name: "Subagents" });
  const commands = view.getByRole("region", { name: "Background commands" });
  // Newest first; a task with no end, on a live session, is running.
  await expect(subagents.getByRole("listitem")).toHaveCount(2);
  await expect(subagents.getByRole("listitem").first()).toContainText("Review the limiter tests");
  await expect(subagents.getByRole("listitem").first()).toContainText("Running");
  await expect(subagents.getByRole("listitem").last()).toContainText("Completed");
  await expect(commands.getByRole("listitem")).toHaveCount(2);
  await expect(commands).toContainText("npm run dev -- --port 5173");
  await expect(commands).toContainText("Failed");
  // What does not exist is said, not left blank.
  await expect(page.getByTestId("agent-tasks-todo")).toContainText("no task-list tool");
  // Read-only: the one button re-reads; nothing starts or stops a task.
  await expect(view.getByRole("button")).toHaveCount(1);
  await expect(view.getByRole("button", { name: "Refresh" })).toBeVisible();
});

test("U4b: a task with no end is running only while the agent's own process is alive", async ({
  page,
}) => {
  // No agent process is found for this conversation (the fixtures' default):
  // the terminal is live, but nothing says the agent in it still is.
  await openV2(page, "app-v2--sessions");
  await page.getByRole("tab", { name: "Agent tasks" }).click();
  const first = page
    .getByTestId("agent-tasks")
    .getByRole("region", { name: "Subagents" })
    .getByRole("listitem")
    .first();
  await expect(first).toContainText("Review the limiter tests");
  await expect(first).toContainText("No end recorded");
  await expect(page.getByTestId("agent-tasks")).not.toContainText("Running");
});

test("U5a: three line comments on the diff go to the agent as one prompt, in order, and into the ledger", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions-changes");
  await expect(page.getByTestId("review-hint")).toContainText("Click a line number");
  const comment = async (line: number, text: string) => {
    await page.getByRole("button", { name: `Comment on src/api.ts:${line}`, exact: true }).click();
    const box = page.getByRole("textbox", { name: `Comment on src/api.ts:${line}` });
    await expect(box).toBeFocused();
    await box.fill(text);
    await page.getByRole("button", { name: "Add comment" }).click();
    await expect(box).toHaveCount(0);
  };
  // Written out of order, on purpose.
  await comment(16, "Say which status in the message");
  await comment(12, "Keep the header on one line");
  // The keyboard adds one too.
  await page.getByRole("button", { name: "Comment on src/api.ts:14", exact: true }).click();
  const third = page.getByRole("textbox", { name: "Comment on src/api.ts:14" });
  await third.fill("Why a new error type?");
  await expect(page.getByRole("button", { name: "Add comment" })).toBeEnabled();
  await third.press("Control+Enter");
  await expect(third).toHaveCount(0);

  const bar = page.getByTestId("review-bar");
  await expect(bar).toContainText("3 review comments");
  // The list is folded until asked for: the diff is what is being read.
  await expect(bar.getByRole("listitem")).toHaveCount(0);
  await bar.getByRole("button", { name: "Show" }).click();
  // Read in file order, top to bottom, whatever order they were written in.
  await expect(bar.getByRole("listitem")).toHaveText([
    /src\/api\.ts:12.*Keep the header/s,
    /src\/api\.ts:14.*Why a new error type/s,
    /src\/api\.ts:16.*Say which status/s,
  ]);
  // A line with a comment says so to a screen reader.
  await expect(
    page.getByRole("button", { name: "Comment on src/api.ts:12 (1 already)" }),
  ).toBeVisible();
  // The removed side of a replaced line takes a comment too, on the old file.
  await expect(
    page.getByRole("button", { name: "Comment on src/api.ts:13 (removed line)", exact: true }),
  ).toBeVisible();
  // One can be taken back before sending.
  await bar.getByRole("button", { name: "Remove the comment on src/api.ts:14" }).click();
  await expect(bar).toContainText("2 review comments");
  await comment(14, "Why a new error type?");

  await page.getByTestId("review-send").click();
  // One ledger line for the batch, with the three references in order.
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const log = (
          window as unknown as {
            __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
          }
        ).__fixtures.invokeLog.filter((l) => l.cmd === "testigo_review_comments");
        return log.map((l) =>
          (l.args.comments as { path: string; line: number; side: string }[]).map(
            (c) => `${c.path}:${c.line}:${c.side}`,
          ),
        );
      }),
    )
    .toEqual([["src/api.ts:12:new", "src/api.ts:14:new", "src/api.ts:16:new"]]);
  await expect(bar).toHaveCount(0);
  await expect(page.getByTestId("review-hint")).toBeVisible();
  // One prompt, waiting in the session's queue like any other the human wrote.
  await page.getByRole("tab", { name: "Conversation" }).click();
  const queue = page.getByTestId("prompt-queue").getByRole("listitem");
  await expect(queue).toHaveCount(1);
  await expect(queue).toContainText("Review comments on the current changes (3):");
  const text = (await queue.textContent()) ?? "";
  const order = ["1. src/api.ts:12", "2. src/api.ts:14", "3. src/api.ts:16"].map((r) =>
    text.indexOf(r),
  );
  expect(order.every((i) => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
});

test("U5b: the diff can be scoped to the last finished turn, taken between its two snapshots", async ({
  page,
}) => {
  await openV2(page, "app-v2--sessions-changes-last-turn");
  const scope = page.getByRole("group", { name: "Diff scope" });
  await expect(scope.getByRole("button", { name: "all changes" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByTestId("scope-last-turn").click();
  const panel = page.getByTestId("last-turn-scope");
  // The last turn that ENDED: the one running now is said, not shown.
  await expect(panel).toContainText("Changed by the last finished turn:");
  await expect(panel).toContainText("A newer turn is running");
  const file = panel.getByRole("button", { name: /tests\/retry\.test\.ts/ });
  await expect(file).toHaveAttribute("aria-pressed", "true");
  // The diff comes from the two snapshots the ledger recorded for that turn.
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
            }
          ).__fixtures.invokeLog.find((l) => l.cmd === "git_diff_turn_file")?.args,
      ),
    )
    .toEqual({
      file: "tests/retry.test.ts",
      preSha: "a1".repeat(20),
      postSha: "b2".repeat(20),
    });
  await expect(page.getByText("gives up after the ceiling")).toBeVisible();
  // A line of the turn's diff takes a review comment like any other.
  await expect(
    page.getByRole("button", { name: "Comment on tests/retry.test.ts:3", exact: true }),
  ).toBeVisible();
  // Back to everything not committed.
  await scope.getByRole("button", { name: "all changes" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByText("gives up after the ceiling")).toHaveCount(0);
});

test("U5b: with no finished turn that has both snapshots, last turn says so instead of an empty diff", async ({
  page,
}) => {
  // The default fixtures' turns carry no snapshots.
  await openV2(page, "app-v2--sessions-changes");
  await page.getByTestId("scope-last-turn").click();
  await expect(page.getByTestId("last-turn-none")).toContainText("No finished turn to show yet");
});

test("U6a: the pull request is created from Changes — a proposed, editable message and one explicit click", async ({
  page,
}) => {
  // Tall enough for the commit row: at the default height the terminal
  // drawer covers the bottom of the changes list.
  await page.setViewportSize({ width: 1280, height: 1200 });
  await openV2(page, "app-v2--sessions-changes-no-pr");
  const calls = (cmd: string) =>
    page.evaluate(
      (c) =>
        (
          window as unknown as {
            __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
          }
        ).__fixtures.invokeLog
          .filter((l) => l.cmd === c)
          .map((l) => l.args),
      cmd,
    );
  await page.getByTestId("create-pr-open").click();
  const dialog = page.getByRole("dialog", { name: "Create pull request" });
  await expect(dialog).toContainText("ac/fix-auth-test → main · 1 commit");
  // Proposed, not sent: opening the dialog publishes nothing.
  const title = dialog.getByRole("textbox", { name: "Title" });
  await expect(title).toHaveValue("Fix auth test");
  await expect(title).toBeFocused();
  const body = dialog.getByRole("textbox", { name: "Description" });
  await expect(body).toHaveValue(/## Evidence[\s\S]*\| `a1b2c3d` \| yes \| verified \|/);
  await expect(page.getByTestId("create-pr-note")).toContainText("your own gh login");
  expect(await calls("pr_create")).toEqual([]);
  expect(await calls("git_push")).toEqual([]);
  // No title, no pull request.
  await title.fill("   ");
  await expect(page.getByTestId("create-pr-submit")).toBeDisabled();
  // The human's words are what is sent.
  await title.fill("Fix the expired fixture token");
  await body.fill("Edited by hand.\n\nSecond line.");
  await dialog.getByRole("checkbox", { name: "Create as a draft" }).click();
  await page.getByTestId("create-pr-submit").click();
  await expect
    .poll(() => calls("pr_create"))
    .toEqual([
      {
        title: "Fix the expired fixture token",
        body: "Edited by hand.\n\nSecond line.",
        base: "main",
        draft: true,
      },
    ]);
  // The branch is published before gh is asked to create anything.
  const order = await page.evaluate(() =>
    (window as unknown as { __fixtures: { invokeLog: { cmd: string }[] } }).__fixtures.invokeLog
      .map((l) => l.cmd)
      .filter((c) => c === "git_push" || c === "pr_create"),
  );
  expect(order).toEqual(["git_push", "pr_create"]);
  await expect(dialog).toHaveCount(0);
});

test("U6a: text that looks like it holds a credential is masked and shown back before anything leaves", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  await openV2(page, "app-v2--sessions-changes-no-pr");
  type Fx = {
    __fixtures: {
      setFixture: (cmd: string, v: unknown) => void;
      invokeLog: { cmd: string; args: Record<string, unknown> }[];
    };
  };
  // The backend's redactor finds something in what the human typed.
  await page.evaluate(() =>
    (window as unknown as Fx).__fixtures.setFixture("pr_redact", {
      title: "Rotate the key",
      body: "key: [REDACTED]",
      changed: true,
    }),
  );
  await page.getByTestId("create-pr-open").click();
  const dialog = page.getByRole("dialog", { name: "Create pull request" });
  const body = dialog.getByRole("textbox", { name: "Description" });
  await dialog.getByRole("textbox", { name: "Title" }).fill("Rotate the key");
  await body.fill("key: sk-live-not-a-real-one");
  await page.getByTestId("create-pr-submit").click();
  // The human gets the masked text to read; the dialog stays open.
  await expect(page.getByTestId("create-pr-masked")).toContainText("Nothing was pushed or created");
  await expect(body).toHaveValue("key: [REDACTED]");
  const sent = await page.evaluate(() =>
    (window as unknown as Fx).__fixtures.invokeLog
      .map((l) => l.cmd)
      .filter((c) => c === "git_push" || c === "pr_create" || c === "git_attach_proof"),
  );
  expect(sent).toEqual([]);
  // Sent again as masked: now it goes, with the text the human last read.
  await page.evaluate(() =>
    (window as unknown as Fx).__fixtures.setFixture("pr_redact", {
      title: "Rotate the key",
      body: "key: [REDACTED]",
      changed: false,
    }),
  );
  await page.getByTestId("create-pr-submit").click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as Fx).__fixtures.invokeLog.find((l) => l.cmd === "pr_create")?.args,
      ),
    )
    .toMatchObject({ title: "Rotate the key", body: "key: [REDACTED]" });
});

test("U6a: Create PR is offered or not for the branch on stage, not for the one last asked about", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  // The PR the store holds belongs to another branch than the one checked
  // out (the fixtures' default): this branch has none, so it can be created.
  await openV2(page, "app-v2--sessions-changes");
  await expect(page.getByTestId("create-pr-open")).toBeEnabled();
  // The checked-out branch is the one with the pull request: not offered.
  await openV2(page, "app-v2--sessions-changes-with-pr");
  await expect(page.getByTestId("create-pr-open")).toBeDisabled();
});

test("U6b: the worktrees view lists every worktree and removes one only after its own confirmation", async ({
  page,
}) => {
  await openV2(page, "app-v2--panel-worktrees");
  const panel = page.getByTestId("worktrees-panel");
  await expect(panel.getByRole("listitem")).toHaveCount(3);
  // The session's worktree: its session and its branch's pull request.
  const retry = page.getByTestId("worktree-ac/retry-path");
  await expect(retry.getByTestId("worktree-pr")).toHaveText("#52 · CI green");
  await expect(retry.getByRole("button", { name: "Open session" })).toBeVisible();
  // One the console did not make: listed, with no exit offered.
  const foreign = page.getByTestId("worktree-fanout/fo-demo-1/p1");
  await expect(foreign.getByRole("button")).toHaveCount(0);
  // One left with no session: discarding it says what would be lost, and
  // nothing is removed until the button in the dialog is pressed.
  const orphan = page.getByTestId("worktree-agent/flaky-login");
  await expect(orphan.getByText("no session")).toBeVisible();
  await orphan.getByRole("button", { name: "Discard…" }).click();
  const dialog = page.getByRole("dialog", { name: "Discard session worktree" });
  await expect(dialog.getByText("3 uncommitted files will be lost")).toBeVisible();
  const discards = () =>
    page.evaluate(() =>
      (
        window as unknown as {
          __fixtures: { invokeLog: { cmd: string; args: Record<string, unknown> }[] };
        }
      ).__fixtures.invokeLog
        .filter((e) => e.cmd === "worktree_discard")
        .map((e) => e.args),
    );
  expect(await discards()).toEqual([]);
  await dialog.getByRole("button", { name: "Discard worktree + branch" }).click();
  await expect(dialog).toBeHidden();
  expect(await discards()).toEqual([
    {
      path: "/home/demo/.cache/agent-console/worktrees/demo-playground-1a2b3c4d/flaky-login",
      branch: "agent/flaky-login",
      deleteBranch: true,
    },
  ]);
});

// v0.103.0 shipped with the chat folded by default (console first) even when
// the terminal had nothing to show: after a restart every session is stopped,
// and the centre was an empty pane — the sessions read as not loaded.
test("console first never leaves the centre empty", async ({ page }) => {
  await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (route) => void route.abort());
  const conversation = page.getByRole("tab", { name: "Conversation" });

  // A stopped session: its conversation and a way to resume it.
  await page.goto("/iframe.html?id=app-v2--sessions-stopped-console-first&viewMode=story");
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });
  await expect(conversation).toBeVisible();
  await expect(page.getByTestId("toggle-chat")).toBeDisabled();

  // The terminal hidden: the conversation takes the centre.
  await page.goto("/iframe.html?id=app-v2--sessions-console-first-drawer-closed&viewMode=story");
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });
  await expect(conversation).toBeVisible();

  // A running terminal still takes the whole centre, the chat one click away.
  await page.goto("/iframe.html?id=app-v2--sessions-console-first&viewMode=story");
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });
  await expect(conversation).toBeHidden();
  await page.getByTestId("toggle-chat").click();
  await expect(conversation).toBeVisible();
});

test("the project switcher lists projects and asks before stopping live sessions", async ({
  page,
}) => {
  await page.route(/^(?!http:\/\/127\.0\.0\.1)/, (route) => void route.abort());
  await page.goto("/iframe.html?id=app-v2--sessions&viewMode=story");
  await page.locator("body[data-story-ready='1']").waitFor({ timeout: 15_000 });

  const trigger = page.getByTestId("project-switcher");
  await expect(trigger).toContainText("demo-playground");
  await trigger.click();
  const rows = page.getByTestId("project-switcher-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("project-switcher-live")).toContainText("1 live session stops");

  // The filter narrows by name; arrows walk the rows.
  const filter = page.getByTestId("project-switcher-filter");
  await expect(filter).toBeFocused();
  await filter.fill("fix");
  await expect(rows).toHaveCount(1);
  await filter.press("ArrowDown");
  await expect(rows.first()).toBeFocused();

  // Going elsewhere with a live session is a question, and "no" changes nothing.
  await rows.first().press("Enter");
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("1 live session in this project will stop");
  await ask.getByRole("button", { name: "Stay here" }).click();
  await expect(ask).toBeHidden();
  await expect(trigger).toContainText("demo-playground");
  await expect(page.getByTestId("sessions-list")).toBeVisible();

  // Escape closes the list and gives the focus back to its button.
  await trigger.click();
  await expect(filter).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(filter).toBeHidden();
  await expect(trigger).toBeFocused();
});
