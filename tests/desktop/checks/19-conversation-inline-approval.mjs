import { join } from "node:path";

import { assert } from "../lib/assert.mjs";
import { environOf, fireHook, installedHook } from "../lib/hooks.mjs";
import { agentProcesses } from "../lib/processes.mjs";
import {
  assertNoAlert,
  gotoSessions,
  selectStopped,
  settle,
  shownSinceResume,
  toggleTheme,
  typeLine,
  visibleText,
} from "../lib/sessions.mjs";

export const id = "conversation-inline-approval";
export const title =
  "A pending approval shows in the session's conversation as a card above the composer, in the same column, with its buttons in reach; Deny there answers the hook";
export const stage = "seeded";

const READY = "DESKTOP-SUITE-STUB-CLAUDE ready";
const BYE = "DESKTOP-SUITE-STUB-CLAUDE bye";
const PROMPT = "DESKTOP-SUITE-INLINE format the files of this project";
const ASKED = { command: "npm run format", description: "DESKTOP-SUITE inline approval" };

const round = (n) => Math.round(n * 10) / 10;

/// Expects the project open, the folder trusted, "Seeded finished" stopped
/// and the window as conversation-reading-column left it. Resumes the
/// session (the simulated claude), raises one permission request for it,
/// denies it on the card in the conversation and leaves the session stopped.
export async function run(driver, ctx) {
  assert(ctx.stubBin, "run.sh provided no simulated agent CLIs: this check starts nothing without");
  const stub = join(ctx.stubBin, "claude");
  const { seed } = ctx;
  const onPermission = await installedHook(ctx, "PermissionRequest", "permissionrequest");
  const onPrompt = await installedHook(ctx, "UserPromptSubmit", "userprompt");

  const { list, main } = await gotoSessions(driver);
  await selectStopped(driver, list, seed.finished.name);
  await (await main.byRole("button", "Resume session")).click();
  const terminal = await driver.css('section[aria-label="Terminal"]');
  // Resumed before by an earlier check: its scrollback already holds the
  // CLI's first line. Wait for the one printed now, and for the process.
  await driver.waitFor(
    async () =>
      (await shownSinceResume(driver, terminal, READY)) &&
      (await agentProcesses(ctx.root)).length === 1,
    { timeoutMs: 20000, what: `"${READY}" printed by the session resumed now, and its process` },
  );
  const running = await agentProcesses(ctx.root);
  assert(
    running.length === 1 && running[0].argv.slice(0, 2).includes(stub),
    `expected one simulated claude, found ${running.map((p) => p.command).join("; ") || "none"}`,
  );
  const env = await environOf(running[0].pid);
  const common = {
    session_id: seed.finished.agentSessionId,
    transcript_path: join(
      env.HOME,
      ".claude",
      "projects",
      "-desktop-suite-project",
      `${seed.finished.agentSessionId}.jsonl`,
    ),
    cwd: ctx.projectDir,
    permission_mode: "default",
  };
  // The chat is folded over a live terminal (console first): bring it up.
  if ((await main.queryRole("tab", "Conversation")).length === 0) {
    await (await terminal.byRole("button", /^Show chat/)).click();
  }
  await main.byRole("tab", "Conversation");

  const prompted = await fireHook(onPrompt, env, ctx.projectDir, {
    ...common,
    hook_event_name: "UserPromptSubmit",
    prompt: PROMPT,
  }).done;
  assert(
    prompted.code === 0,
    `the UserPromptSubmit hook exited ${prompted.code}: ${prompted.stderr}`,
  );

  // As with a real CLI, the request comes once the prompt's turn is in the
  // conversation. Raised before that, the card shares the thread with the
  // "Launching claude…" notice and the turn of an earlier check, a state of
  // a few hundred milliseconds that says nothing of where the card settles.
  await driver.waitFor(async () => (await visibleText(driver, main)).join("\n").includes(PROMPT), {
    timeoutMs: 15000,
    what: "the turn of the prompt in the conversation",
  });

  const hook = fireHook(onPermission, env, ctx.projectDir, {
    ...common,
    hook_event_name: "PermissionRequest",
    tool_name: "Bash",
    tool_input: ASKED,
  });
  let ended = null;
  hook.done.then((r) => (ended = r));
  try {
    // The card, in the conversation, without going to the Inbox.
    const card = await driver.waitFor(
      async () => {
        for (const c of await driver.cssAll(
          'main [data-testid="inline-approvals"] [data-testid^="decision-"]',
        )) {
          if ((await visibleText(driver, c)).join(" ").includes(ASKED.command)) return c;
        }
        return null;
      },
      { timeoutMs: 15000, what: `a card for "${ASKED.command}" in the conversation` },
    );
    assert(ended === null, `the hook answered before anyone decided: ${ended?.stdout}`);

    const measure = () =>
      driver.exec(
        `const [main, card] = arguments;
       const box = (el) => {
         const r = el.getBoundingClientRect();
         return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
       };
       const field = Array.from(main.querySelectorAll("textarea,[contenteditable=true],input[type=text]"))
         .find((f) => f.getClientRects().length > 0);
       let composer = field || null;
       while (composer && composer !== main && !/max-w-\\[52rem\\]/.test(composer.className || "")) {
         composer = composer.parentElement;
       }
       const buttons = Array.from(card.querySelectorAll("button")).map((b) => {
         const r = b.getBoundingClientRect();
         const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
         return {
           name: (b.getAttribute("aria-label") || b.textContent || "").replace(/\\s+/g, " ").trim(),
           inView: r.width > 0 && r.top >= 0 && r.bottom <= window.innerHeight,
           onTop: Boolean(at) && (b.contains(at) || at.contains(b)),
           tabbable: b.tabIndex >= 0 && !b.disabled,
         };
       });
       return {
         main: box(main),
         card: box(card.closest('[data-testid="inline-approvals"]')),
         composer: composer && composer !== main ? box(composer) : null,
         buttons,
         scroll: (() => {
           let el = card;
           while (el && el !== main && !(el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
           return el && el !== main ? { top: el.scrollTop, room: el.scrollHeight - el.clientHeight } : null;
         })(),
       };`,
        main,
        card,
      );
    // The card comes in at the end of the thread, and the thread follows it
    // down. Give that the time a person would (four seconds); what is judged
    // is where the card is then, and the report says what it was at first.
    const first = await measure();
    const startedBelow = first.composer && first.card.bottom > first.composer.top + 1;
    let g = first;
    if (startedBelow) {
      const t0 = Date.now();
      await driver
        .waitFor(
          async () => {
            g = await measure();
            return g.composer && g.card.bottom <= g.composer.top + 1;
          },
          { timeoutMs: 4000, what: "the thread to follow the approval card down" },
        )
        .catch(() => {});
      const settled = g.composer && g.card.bottom <= g.composer.top + 1;
      ctx.note(
        `when the card came in its bottom was at ${round(first.card.bottom)} px, under the composer's top (${round(first.composer.top)} px), the thread scrolled to ${first.scroll ? `${round(first.scroll.top)} of ${round(first.scroll.room)} px` : "(no scrolling box found)"}; ${settled ? `it was above the composer ${Date.now() - t0} ms later` : `four seconds later it still was (thread at ${g.scroll ? `${round(g.scroll.top)} of ${round(g.scroll.room)} px` : "?"})`}`,
      );
    }
    ctx.note(
      `centre ${round(g.main.width)} px; approval card ${round(g.card.left)}–${round(g.card.right)} (${round(g.card.width)} px); composer ${g.composer ? `${round(g.composer.left)}–${round(g.composer.right)} (${round(g.composer.width)} px)` : "not found"}; buttons: ${g.buttons.map((b) => b.name).join(", ")}`,
    );
    await ctx.shot("card");
    // The same state in the other theme, for the eye; and with a terminal
    // that is live, the terminal still runs the whole width of the centre.
    const back = await toggleTheme(driver);
    try {
      await settle();
      await ctx.shot(`card-${back === "dark" ? "light" : "dark"}`);
    } finally {
      await toggleTheme(driver);
    }
    const live = await driver.exec(
      `const r = (el) => el.getBoundingClientRect();
       return { terminal: r(arguments[1]).width, main: r(arguments[0]).width };`,
      main,
      terminal,
    );
    ctx.note(`live terminal ${round(live.terminal)} px wide on a ${round(live.main)} px centre`);
    assert(
      live.terminal >= live.main - 2,
      `the live terminal (${round(live.terminal)} px) does not keep the full width of the centre (${round(live.main)} px)`,
    );
    assert(g.composer, "the composer is not on screen under the approval card");
    assert(
      g.card.bottom <= g.composer.top + 1,
      `the approval card (bottom ${round(g.card.bottom)}) is not above the composer (top ${round(g.composer.top)})`,
    );
    assert(
      Math.abs(g.card.left - g.composer.left) <= 2 &&
        Math.abs(g.card.right - g.composer.right) <= 2,
      `the approval card (${round(g.card.left)}–${round(g.card.right)}) and the composer (${round(g.composer.left)}–${round(g.composer.right)}) do not share a column`,
    );
    for (const want of ["Deny", "Approve once"]) {
      const b = g.buttons.find((x) => x.name.startsWith(want));
      assert(b, `the card has no "${want}" button: ${g.buttons.map((x) => x.name).join(", ")}`);
      assert(b.inView, `"${want}" is outside the window`);
      assert(b.onTop, `"${want}" is covered by something else`);
      assert(b.tabbable, `"${want}" cannot be reached with the keyboard`);
    }

    // Deny, on the card: the hook reads the answer and tells the CLI.
    await (await card.byRole("button", /^Deny/)).click();
    const result = await driver.waitFor(() => ended, {
      timeoutMs: 15000,
      what: "the hook to end once the card was denied",
    });
    const answer = JSON.parse(result.stdout || "{}").hookSpecificOutput;
    assert(
      answer?.decision?.behavior === "deny",
      `the hook did not tell the CLI to deny: ${result.stdout || "(nothing)"}`,
    );
    await driver.waitFor(
      async () => (await driver.cssAll('main [data-testid="inline-approvals"]')).length === 0,
      { what: "the card to leave the conversation once decided" },
    );
  } finally {
    if (ended === null) hook.child.kill("SIGKILL");
    // Leave the session stopped.
    await typeLine(driver, terminal, "");
    await driver.waitFor(() => shownSinceResume(driver, terminal, BYE), {
      timeoutMs: 15000,
      what: `"${BYE}" in the terminal`,
    });
    await typeLine(driver, terminal, "exit");
    await driver.waitFor(
      async () => (await visibleText(driver, terminal)).join(" ").includes("exited"),
      { timeoutMs: 15000, what: 'the terminal strip to say the session "exited"' },
    );
    await driver.waitFor(async () => (await agentProcesses(ctx.root)).length === 0, {
      what: "no agent CLI process of this run left",
    });
  }
  await assertNoAlert(driver, "after the inline approval");
}
