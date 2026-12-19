import { Key } from "../lib/webdriver.mjs";
import { assert } from "../lib/assert.mjs";

export const id = "guide-first-verified-turn";
export const title =
  "Getting Started ends at a verified turn: the ledger's verdict ticks the step, Open Proof ticks the next";
export const stage = "seeded";

/// Each step of the guide as { title, done, text, button }, in order.
const STEPS = `
  return Array.from(arguments[0].querySelectorAll("li.gs-step")).map((li) => ({
    title: (li.querySelector(".gs-step-title")?.textContent ?? "").trim(),
    done: li.classList.contains("done"),
    text: li.innerText,
    button: (li.querySelector("button.wb-cta")?.textContent ?? "").trim(),
  }));
`;

/// Opens the guide the way a user without the first-run pop-up does: the
/// command palette's "Open Getting Started".
async function openGuide(driver) {
  await driver.exec("document.activeElement && document.activeElement.blur()");
  await driver.press(Key.Control, "p");
  const field = await driver.byRole("textbox", /^Search files & actions/);
  await field.type(">open getting started");
  await driver.waitFor(
    async () => {
      const labels = await driver.exec(
        `return Array.from(document.querySelectorAll(".palette-label")).map((n) => n.textContent.trim());`,
      );
      return labels[0] === "Open Getting Started";
    },
    { what: '"Open Getting Started" as the first palette result' },
  );
  await field.type(Key.Enter);
  return driver.byRole("dialog", "Getting Started");
}

const step = (steps, title) => {
  const found = steps.find((s) => s.title === title);
  assert(
    found,
    `the guide has no step "${title}"; it lists: ${steps.map((s) => s.title).join(", ")}`,
  );
  return found;
};

/// Expects the seeded project open, whose ledger holds one turn the console
/// verified. Sends no prompt and starts no agent. Leaves the app on Proof.
export async function run(driver) {
  let dialog = await openGuide(driver);
  // The section labels are drawn in capitals by the stylesheet: read the
  // words as written, not as rendered.
  const text = await driver.exec("return arguments[0].textContent", dialog);
  assert(text.includes("Your first verified turn"), "the first section is not the verified turn");

  let steps = await driver.exec(STEPS, dialog);
  const titles = steps.map((s) => s.title);
  const order = [
    "Send your first prompt",
    "Get a turn verified",
    "See the proof behind it",
    "Review your permissions",
  ].map((t) => titles.indexOf(t));
  assert(!order.includes(-1), `a step of the first path is missing: ${titles.join(", ")}`);
  assert(
    order.every((at, i) => i === 0 || at > order[i - 1]),
    `the first path is out of order: ${titles.join(", ")}`,
  );
  const optional = text.indexOf("Optional next steps");
  assert(
    optional > text.indexOf("Review your permissions") &&
      text.indexOf("Generate skills with the Advisor") > optional,
    "the Advisor is not under the optional next steps",
  );

  // The verdict in the ledger, not a click and not the agent's word, ticks it.
  const verified = step(steps, "Get a turn verified");
  assert(verified.done, `the ledger holds a verified turn but the step is open: ${verified.text}`);
  assert(verified.text.includes("exited 0"), `the step does not say why: ${verified.text}`);

  const proof = step(steps, "See the proof behind it");
  assert(!proof.done, "the proof step is ticked before Proof was opened");
  assert(proof.button.startsWith("Open Proof"), `the proof step offers "${proof.button}"`);
  const items = await driver.cssAll("li.gs-step");
  const proofItem = items[titles.indexOf("See the proof behind it")];
  await (await proofItem.byRole("button", /^Open Proof/)).click();
  await driver.gone("dialog", "Getting Started");

  // It lands on Proof, on the turns the ledger witnessed.
  const rail = await driver.byRole("navigation", "Destinations");
  const proofButton = await rail.byRole("button", /^Proof( \(\d+\))?$/);
  await driver.waitFor(async () => (await proofButton.attr("aria-current")) === "page", {
    what: "Proof to become the current destination",
  });
  await driver.byRole("region", "Turns");

  dialog = await openGuide(driver);
  steps = await driver.exec(STEPS, dialog);
  assert(step(steps, "See the proof behind it").done, "opening Proof did not tick its step");
  assert(step(steps, "Get a turn verified").done, "the verified step lost its tick");
  await (await dialog.byRole("button", "Close")).click();
  await driver.gone("dialog", "Getting Started");
}
