/// What to write to a fresh xterm right after replaying a saved scrollback.
///
/// The saved scrollback is the raw tail of a live agent TUI, so it carries the
/// mode-ENABLE sequences (mouse tracking, focus reporting, bracketed paste,
/// alt-screen) but not the matching disables — those only fire on a clean
/// exit we never captured. Replaying it leaves the fresh xterm with those
/// modes stuck on; with any-event mouse tracking (\x1b[?1003h) that means
/// every mouse move floods the bare shell with SGR reports it tries to run as
/// commands ("command not found"). The input-affecting modes are reset so the
/// terminal is sane while the shell holds the prompt; the relaunched agent
/// re-enables whatever it needs on startup.
///
/// The alt-screen is the exception: it is left only when the replay ended
/// inside it. `\x1b[?1049l` is not a no-op on the normal screen — xterm
/// restores the saved cursor, which on a fresh terminal is the top-left
/// corner, and everything written afterwards ("── resumed ──", the shell's
/// prompt) lands on top of the scrollback that was just replayed.

/// Mouse tracking (1000, 1002, 1003), focus reporting (1004), SGR mouse
/// coordinates (1006) and bracketed paste (2004). Turning these off when they
/// are already off does nothing.
const INPUT_MODES_OFF = "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?2004l";

/// Colours and the line-drawing character set the dead TUI may have left on
/// (`ESC [ 0 m`, `ESC ( B`, and SI in case it was drawing from G1), so the shell's prompt is not drawn with them.
/// Restoring the cursor used to do this by accident.
const PEN_RESET = "\x1b[0m\x1b(B\x0f";

/// A DEC private mode set/reset (`ESC [ ? <params> h|l`), or a full reset
/// (`ESC c`), which puts the terminal back on the normal screen.
// eslint-disable-next-line no-control-regex
const SCREEN_SWITCH = /\x1b(?:c|\[\?([0-9;]*)([hl]))/g;

/// The three ways into the alt-screen. 1049 also saves the cursor on the way
/// in and restores it on the way out; 47 and 1047 only switch.
const ALT_SCREEN_MODES = new Set(["47", "1047", "1049"]);

/// The alt-screen mode the scrollback ends inside, or null when it ends on
/// the normal screen. Only the text given counts: a scrollback cut after the
/// program entered the alt-screen does not put the terminal that replays it
/// there either.
export function altScreenLeftOn(scrollback: string): "47" | "1047" | "1049" | null {
  let on: "47" | "1047" | "1049" | null = null;
  for (const m of scrollback.matchAll(SCREEN_SWITCH)) {
    if (m[1] === undefined) {
      on = null;
      continue;
    }
    for (const mode of m[1].split(";")) {
      if (!ALT_SCREEN_MODES.has(mode)) continue;
      on = m[2] === "h" ? (mode as "47" | "1047" | "1049") : null;
    }
  }
  return on;
}

/// The sequence that follows the replay of `scrollback`.
export function resetAfterReplay(scrollback: string): string {
  const alt = altScreenLeftOn(scrollback);
  // Left the way it was entered: 1049 restores the cursor it saved on the
  // normal screen; after 47 or 1047 nothing was saved, so nothing is restored.
  const leaveAlt = alt ? `\x1b[?${alt}l` : "";
  return `${INPUT_MODES_OFF}${leaveAlt}${PEN_RESET}`;
}
