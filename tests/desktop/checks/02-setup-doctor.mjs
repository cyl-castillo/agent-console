import { assert } from "../lib/assert.mjs";

export const id = "setup-doctor";
export const title = "Getting Started opens on first run and its doctor lists the CLIs found";

/// One row per tool, as lines of text. Step rows contain the doctor's rows,
/// so only the innermost list items are read.
const DOCTOR_ROWS = `
  return Array.from(arguments[0].querySelectorAll("li"))
    .filter((li) => !li.querySelector("li"))
    .map((li) => li.innerText.split("\\n").map((s) => s.trim()).filter(Boolean));
`;

const versionNumber = (text) => /\d+\.\d+(\.\d+)?/.exec(text ?? "")?.[0] ?? null;

/// The doctor's answer is compared with what `<tool> --version` says outside
/// the application (ctx.hostTools), tool by tool: a row that only exists, or
/// shows a version that is not the installed one, fails.
export async function run(driver, ctx) {
  const dialog = await driver.byRole("dialog", "Getting Started", { timeoutMs: 30000 });
  const tools = Object.keys(ctx.hostTools);
  const rowFor = (rows, tool) => rows.find((r) => r.includes(tool) && !r.includes("login"));

  const rows = await driver.waitFor(
    async () => {
      const all = await driver.exec(DOCTOR_ROWS, dialog);
      return tools.every((t) => rowFor(all, t)) ? all : null;
    },
    { timeoutMs: 30000, what: `a doctor row for each of ${tools.join(", ")}` },
  );

  for (const tool of tools) {
    const row = rowFor(rows, tool);
    const host = ctx.hostTools[tool];
    const shown = row.join(" | ");
    if (host.found) {
      assert(!row.includes("not found"), `${tool} is installed but the doctor says: ${shown}`);
      const expected = versionNumber(host.version);
      assert(expected, `could not read a version from "${host.version}" for ${tool}`);
      assert(
        row.some((line) => line.includes(expected)),
        `${tool} is ${expected} on this machine but the doctor shows: ${shown}`,
      );
    } else {
      assert(row.includes("not found"), `${tool} is not installed but the doctor says: ${shown}`);
    }
  }

  // Leave the picker clear for the next check, through the dialog's own button.
  await (await dialog.byRole("button", "Close")).click();
  await driver.gone("dialog", "Getting Started");
}
