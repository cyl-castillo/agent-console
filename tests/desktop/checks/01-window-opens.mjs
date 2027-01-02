export const id = "window-opens";
export const title = "The window opens on the project picker";

const HEADING = "AGENT CONSOLE";
const BUTTON = "Open folder";
const DOCUMENT_TITLE = "Agent Console";

/// Runs in the page. True when the picker's heading and its button are laid
/// out, whether or not a modal dialog has made the page behind it inert.
/// `byRole` cannot answer that: it leaves out what a dialog hides from
/// assistive technology, which is the right answer everywhere else.
const PICKER_LAID_OUT = `
  const clean = (s) => (s || "").replace(/\\s+/g, " ").trim();
  const laidOut = (selector, text) =>
    Array.from(document.querySelectorAll(selector)).some(
      (el) =>
        clean(el.textContent) === text &&
        el.getClientRects().length > 0 &&
        getComputedStyle(el).visibility !== "hidden",
    );
  return laidOut("h1", arguments[0]) && laidOut("button", arguments[1]);
`;

/// A blank webview (the frontend failed to load or threw on mount) has no
/// heading, no button and no dialog, so this fails on it.
///
/// On a first run Getting Started opens by itself over the picker, some time
/// after the picker is drawn, and from then on the picker is inert. The check
/// used to look for the heading and then for the button, and failed about one
/// run in three when the guide opened between the two. Both states are a
/// window that opened on the picker: the picker alone, found by role, or the
/// guide open with the picker laid out behind it. The guide is left open:
/// `setup-doctor` is the check that it opened by itself, and it closes it.
export async function run(driver, ctx) {
  const url = await driver.url();
  if (!url.startsWith("tauri://")) throw new Error(`unexpected page: ${url}`);

  // The document's title is the page's name for assistive technology and for
  // WebDriver. It was the project template's ("Tauri + React + Typescript")
  // long after the native window was titled in `tauri.conf.json`.
  const documentTitle = await driver.title();
  if (documentTitle !== DOCUMENT_TITLE) {
    throw new Error(`the document is titled "${documentTitle}", not "${DOCUMENT_TITLE}"`);
  }

  const state = await driver.waitFor(
    async () => {
      const [heading] = await driver.queryRole("heading", HEADING);
      const [open] = await driver.queryRole("button", BUTTON);
      if (heading && open) return { open };
      const [guide] = await driver.queryRole("dialog", "Getting Started");
      if (guide && (await driver.exec(PICKER_LAID_OUT, HEADING, BUTTON))) return { guide };
      return null;
    },
    {
      timeoutMs: 20000,
      what: `heading "${HEADING}" and button "${BUTTON}", alone or behind Getting Started`,
    },
  );

  if (state.open) {
    // The guide can open between the lookup and this call; the element is
    // still displayed then, only inert.
    if (!(await state.open.displayed())) throw new Error(`"${BUTTON}" is not displayed`);
  } else {
    ctx.note("Getting Started was already open over the picker when the window was first read.");
  }
}
