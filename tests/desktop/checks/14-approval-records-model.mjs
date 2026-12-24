import { join } from "node:path";

import { assert } from "../lib/assert.mjs";
import { chainProblem, environOf, fireHook, installedHook, readLedger } from "../lib/hooks.mjs";
import { agentProcesses } from "../lib/processes.mjs";
import {
  assertNoAlert,
  gotoSessions,
  legible,
  selectStopped,
  terminalLines,
  typeLine,
  visibleText,
} from "../lib/sessions.mjs";

export const id = "approval-records-model";
export const title =
  "A permission request reaches the Inbox, its card says which model is asking when the engine reported one and nothing when it reported none, it is approved there, the ledger records the model and context window the engine reported, or none, and Proof shows both where they can be read, in the Inspector and in the Turns view";
export const stage = "seeded";

const READY = "DESKTOP-SUITE-STUB-CLAUDE ready";
const BYE = "DESKTOP-SUITE-STUB-CLAUDE bye";
const PROMPT = "DESKTOP-SUITE-APPROVAL run the tests and the linter of this project";
/// What Claude 2.1.345 and later add to the payload of its permission hook,
/// in the shape the tests of #430 use (`hook-bridge/src/main.rs`,
/// `a_request_carries_the_model_and_window_the_engine_reported`): a plain
/// model id and `context_window.context_window_size`. No payload captured
/// from a real 2.1.345 exists in the repository (TESTIGO.md says so).
const MODEL = "claude-opus-5-5[1m]";
const WINDOW = 1_000_000;
const WITH_MODEL = { command: "npm test", description: "DESKTOP-SUITE with model" };
const WITHOUT_MODEL = { command: "npm run lint", description: "DESKTOP-SUITE without model" };

/// A finding, not a condition to wait longer for.
class Stop extends Error {}

const shows = async (driver, terminal, words) =>
  (await terminalLines(driver, terminal)).some((line) => line.includes(words));

/// Expects what session-resume-restores-terminal leaves: "Seeded finished"
/// selected and stopped, the folder trusted, the chat shown, a transcript
/// for it in the run's home. Resumes it (the simulated claude), sends hook
/// payloads for it, and leaves it stopped again.
export async function run(driver, ctx) {
  assert(ctx.stubBin, "run.sh provided no simulated agent CLIs: this check starts nothing without");
  const stub = join(ctx.stubBin, "claude");
  const { seed } = ctx;

  // What the application installed for Claude, in this run's home.
  const onPermission = await installedHook(ctx, "PermissionRequest", "permissionrequest");
  const onPrompt = await installedHook(ctx, "UserPromptSubmit", "userprompt");

  // A live session: the hooks only act inside one (its environment says so).
  const { rail, list, main } = await gotoSessions(driver);
  await selectStopped(driver, list, seed.finished.name);
  await (await main.byRole("button", "Resume session")).click();
  const terminal = await driver.css('section[aria-label="Terminal"]');
  await driver.waitFor(() => shows(driver, terminal, READY), {
    timeoutMs: 20000,
    what: `"${READY}" in the terminal of the resumed session`,
  });
  const running = await agentProcesses(ctx.root);
  assert(
    running.length === 1 && running[0].argv.slice(0, 2).includes(stub),
    `expected one simulated claude, found ${running.map((p) => p.command).join("; ") || "none"}`,
  );
  // The environment the application gave the CLI is the one its hooks get.
  const env = await environOf(running[0].pid);
  assert(
    env.AGENT_CONSOLE_BRIDGE === "1",
    "the session's environment does not switch the bridge on",
  );
  assert(
    env.AGENT_CONSOLE_TERM_ID === seed.finished.id,
    `the session's environment names terminal ${env.AGENT_CONSOLE_TERM_ID}, not ${seed.finished.id}`,
  );
  assert(
    (env.AGENT_CONSOLE_SESSION_DIR ?? "").startsWith(`${ctx.root}/`),
    `the session's hook directory (${env.AGENT_CONSOLE_SESSION_DIR}) is not this run's`,
  );

  const ledgerPath = seed.ledgerFile;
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

  // A prompt opens the turn the approvals belong to (Claude fires this hook
  // before any tool). Shape: fixtures/hooks/claude-2.1.333-userpromptsubmit-*.
  const prompted = await fireHook(onPrompt, env, ctx.projectDir, {
    ...common,
    hook_event_name: "UserPromptSubmit",
    prompt: PROMPT,
  }).done;
  assert(
    prompted.code === 0,
    `the UserPromptSubmit hook exited ${prompted.code}: ${prompted.stderr}`,
  );
  const turnId = await driver.waitFor(
    async () =>
      (await readLedger(ledgerPath)).find(
        ({ event }) => event.kind === "prompt" && event.payload?.prompt === PROMPT,
      )?.event.turnId,
    { timeoutMs: 15000, what: "the prompt in the ledger on disk" },
  );

  /// One permission request from the hook to the ledger, approved by hand.
  const approve = async (toolInput, extra, label) => {
    const hook = fireHook(onPermission, env, ctx.projectDir, {
      ...common,
      hook_event_name: "PermissionRequest",
      tool_name: "Bash",
      tool_input: toolInput,
      ...extra,
    });
    let ended = null;
    hook.done.then((r) => (ended = r));

    // It reaches the Inbox as a card, with what is asked.
    await (await rail.byRole("button", /^Inbox( \(\d+\))?$/)).click();
    const card = await driver.waitFor(
      async () => {
        for (const c of await driver.cssAll('[data-testid^="decision-"]')) {
          if ((await visibleText(driver, c)).join(" ").includes(toolInput.command)) return c;
        }
        return null;
      },
      { timeoutMs: 15000, what: `${label}: a card for "${toolInput.command}" in the Inbox` },
    );
    const cardText = (await visibleText(driver, card)).join(" ");
    assert(cardText.includes("Bash"), `${label}: the card does not name the tool: ${cardText}`);
    assert(ended === null, `${label}: the hook answered before anyone decided: ${ended?.stdout}`);
    const approvalId = (await card.attr("data-testid")).slice("decision-".length);
    await ctx.shot(`${label}-inbox`);

    await (await card.byRole("button", /^Approve once/)).click();
    // The hook ends when it reads the console's answer. If the console takes
    // its own answer for a forged one it deletes it, and the hook would wait
    // out its 90 seconds: that is looked for too, and said as what it is.
    const result = await driver
      .waitFor(
        async () => {
          if (ended) return ended;
          const forged = (await readLedger(ledgerPath)).find(
            ({ event }) =>
              event.kind === "approval_forged" && event.payload?.approvalId === approvalId,
          );
          if (!forged) return null;
          hook.child.kill("SIGKILL");
          throw new Stop(
            `${label}: "Approve once" was clicked on the card and the console recorded its own answer as forged (ledger seq ${forged.event.seq}: ${JSON.stringify(forged.event.payload)}); the answer was withdrawn and the session interrupted`,
          );
        },
        {
          timeoutMs: 15000,
          what: `${label}: the hook to end once the card was approved`,
          stopOn: Stop,
        },
      )
      .catch((err) => {
        hook.child.kill("SIGKILL");
        throw err;
      });
    assert(result.code === 0, `${label}: the hook exited ${result.code}: ${result.stderr}`);
    // What Claude reads back: the decision, in PermissionRequest's schema.
    const answer = JSON.parse(result.stdout || "{}").hookSpecificOutput;
    assert(
      answer?.hookEventName === "PermissionRequest" && answer.decision?.behavior === "allow",
      `${label}: the hook did not tell the CLI to allow: ${result.stdout || "(nothing)"}`,
    );
    await driver.waitFor(
      async () => (await driver.cssAll(`[data-testid="decision-${approvalId}"]`)).length === 0,
      { what: `${label}: the card to leave the Inbox once decided` },
    );

    // The ledger on disk: the request, and the decision that answers it.
    const { request, decision } = await driver.waitFor(
      async () => {
        const ledger = await readLedger(ledgerPath);
        const of = (kind) =>
          ledger.find(
            ({ event }) => event.kind === kind && event.payload?.approvalId === approvalId,
          )?.event;
        const [request, decision] = [of("approval_request"), of("approval_decision")];
        return request && decision ? { request, decision } : null;
      },
      { timeoutMs: 15000, what: `${label}: the request and its decision in the ledger on disk` },
    );
    assert(
      request.payload.tool === "Bash" && request.payload.input?.command === toolInput.command,
      `${label}: the ledger's request is not the one sent: ${JSON.stringify(request.payload)}`,
    );
    assert(
      request.turnId === turnId && request.termId === seed.finished.id,
      `${label}: the request is not filed under the session's open turn`,
    );
    assert(
      decision.payload.decision === "allow" && decision.actor === "human",
      `${label}: the ledger's decision is ${JSON.stringify(decision.payload)} by ${decision.actor}`,
    );
    return { approvalId, request, decision, cardText };
  };

  const withModel = await approve(
    WITH_MODEL,
    { model: MODEL, context_window: { context_window_size: WINDOW } },
    "with-model",
  );
  assert(
    withModel.request.payload.model === MODEL && withModel.request.payload.contextWindow === WINDOW,
    `the ledger's request does not carry the model and window sent: ${JSON.stringify(withModel.request.payload)}`,
  );
  assert(
    !("model" in withModel.decision.payload) && !("contextWindow" in withModel.decision.payload),
    "the decision repeats the model (TESTIGO.md: it is joined by approvalId)",
  );

  // The card the person decided on said who was asking, in the sentence
  // Proof's Turns view uses afterwards (checked there further down).
  const askedOnCard = `asked by ${MODEL} with a 1M context window, as the engine reported`;
  assert(
    withModel.cardText.toLowerCase().includes(askedOnCard.toLowerCase()),
    `the Inbox card of a request that reported its model should say "${askedOnCard}"; it says: ${withModel.cardText}`,
  );

  const without = await approve(WITHOUT_MODEL, {}, "without-model");
  assert(
    !/asked (by|with)|context window/i.test(without.cardText),
    `the Inbox card of a request that reported no model names one anyway: ${without.cardText}`,
  );
  assert(
    !("model" in without.request.payload) && !("contextWindow" in without.request.payload),
    `nothing was reported and the ledger still holds a model or a window: ${JSON.stringify(without.request.payload)}`,
  );

  // The chain, recomputed here from the bytes on disk.
  const ledger = await readLedger(ledgerPath);
  const problem = chainProblem(ledger);
  assert(problem === null, `the ledger on disk does not verify: ${problem}`);

  // ---- Proof: the turn as the ledger holds it, in the Inspector.
  await (await rail.byRole("button", /^Proof( \(\d+\))?$/)).click();
  await (await driver.byRole("button", new RegExp(`^Turn ${turnId}`))).click();
  const inspector = await driver.css('[data-testid="turn-inspector"]');
  await driver.waitFor(
    async () => (await visibleText(driver, inspector)).join(" ").includes("chain verified"),
    { what: 'the selected turn to say "chain verified" in Proof' },
  );
  /// The row Proof draws for one ledger event: its text, whole.
  const rowOf = async (event) => {
    const found = await driver.exec(
      `const want = "#" + arguments[1];
       return Array.from(arguments[0].querySelectorAll("li")).find(
         (li) => li.firstElementChild?.firstElementChild?.textContent.trim() === want) || null;`,
      inspector,
      event.seq,
    );
    assert(found, `Proof does not list seq ${event.seq} (${event.kind}) under the turn`);
    return { row: found, text: await driver.exec("return arguments[0].textContent;", found) };
  };
  const shown = await rowOf(withModel.request);
  assert(
    shown.text.includes("approval_request") &&
      shown.text.includes(`model: ${MODEL}`) &&
      shown.text.includes(`contextWindow: ${WINDOW}`),
    `Proof's row for the request does not hold the model and window of the ledger: ${shown.text}`,
  );
  for (const event of [without.request, withModel.decision, without.decision]) {
    const { text } = await rowOf(event);
    assert(
      !/model|contextWindow/i.test(text),
      `Proof shows a model or a window for seq ${event.seq} (${event.kind}), whose ledger line has none: ${text}`,
    );
  }
  // The row wraps its pairs: both values have to be painted where a person
  // can read them, at the width the Inspector has (it used to be one line
  // cut where the column ends, with the model past the cut).
  await driver.exec('arguments[0].scrollIntoView({ block: "center" });', shown.row);
  const readable = {
    model: (await legible(driver, shown.row, `model: ${MODEL}`)).readable,
    window: (await legible(driver, shown.row, `contextWindow: ${WINDOW}`)).readable,
  };
  const column = await driver.exec(
    "return Math.round(arguments[0].getBoundingClientRect().width);",
    inspector,
  );
  assert(
    readable.model && readable.window,
    `Proof, Inspector (${column} px wide), row of the approval request: the model is ${readable.model ? "readable" : "in the row but cut off, not readable"}; the context window is ${readable.window ? "readable" : "in the row but cut off, not readable"}`,
  );
  await ctx.shot("proof-turn");
  // The Turns view: each approval with its tool and decision, and the model
  // that asked next to the one whose request reported it, and only there.
  const turnsMain = await driver.byRole("main", null);
  const turnsText = (await visibleText(driver, turnsMain)).join(" ");
  assert(
    turnsText.includes(PROMPT) && turnsText.split("approved once").length - 1 >= 2,
    "Proof's Turns view does not show the prompt with its two approvals",
  );
  // Looked for in the page's text, not only in what is painted now: the
  // line may sit below the fold until it is scrolled to, just below.
  const asked = `asked by ${MODEL} with a 1M context window, as the engine reported`;
  const turnsAll = await driver.exec("return arguments[0].textContent;", turnsMain);
  const mentions = turnsAll.split("asked by").length - 1;
  assert(
    turnsAll.includes(asked) && mentions === 1,
    `Proof's Turns view should say "${asked}" once, next to the approval whose request reported a model; it says "asked by" ${mentions} time(s): ${turnsText.slice(0, 600)}`,
  );
  // Painted where a person can read it: the sentence may wrap, so every
  // line of it is looked at, once it is scrolled into view.
  const painted = await driver.exec(
    `const [root, words] = arguments;
     const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
     for (let node = walker.nextNode(); node; node = walker.nextNode()) {
       const at = node.nodeValue.indexOf(words);
       if (at < 0) continue;
       node.parentElement.scrollIntoView({ block: "center" });
       const range = document.createRange();
       range.setStart(node, at);
       range.setEnd(node, at + words.length);
       const lines = Array.from(range.getClientRects()).filter((r) => r.width >= 1);
       if (lines.length === 0) continue;
       return (
         lines.every((r) => {
           const y = r.top + r.height / 2;
           return [r.left + 1, r.right - 1].every((x) => {
             const hit = document.elementFromPoint(x, y);
             return Boolean(hit) && node.parentElement.contains(hit);
           });
         })
       );
     }
     return false;`,
    turnsMain,
    asked,
  );
  assert(
    painted,
    `Proof, Turns view: "${asked}" is in the page but cut off or covered, not readable`,
  );
  await ctx.shot("proof-turns-model");
  // The Ledger view: the application's own verification of the same file.
  await (await driver.byRole("button", "Ledger")).click();
  await driver.waitFor(
    async () => {
      const total = (await readLedger(ledgerPath)).length;
      const text = (await visibleText(driver, await driver.byRole("main", null))).join(" ");
      return text.includes(`chain ✓ ${total}`);
    },
    {
      timeoutMs: 15000,
      what: 'Proof\'s Ledger view to say "chain ✓" with the number of lines on disk',
    },
  );
  await ctx.shot("proof-ledger");
  await (await driver.byRole("button", "Turns")).click();

  // Leave it stopped.
  await gotoSessions(driver);
  await typeLine(driver, terminal, "");
  await driver.waitFor(() => shows(driver, terminal, BYE), {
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
  await assertNoAlert(driver, "after the approvals");
}
