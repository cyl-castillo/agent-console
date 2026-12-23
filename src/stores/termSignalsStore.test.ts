import { describe, expect, it } from "vitest";
import {
  BOOT_OVERRIDE_AFTER_MS,
  BOOT_TIMEOUT_MS,
  bootOverdue,
  detect,
  isBooting,
  type TermSignals,
} from "./termSignalsStore";

const boot: TermSignals = { booting: true, bootedAt: 1000 };

describe("terminal signals (F3)", () => {
  it("sees the trust question, the login ask and a missing command through ANSI noise", () => {
    expect(
      detect(
        boot,
        "",
        "\x1b[1mQuick safety check:\x1b[0m Is this a project you created or one you trust?",
        2000,
      ).next.trust,
    ).toBe(2000);
    expect(detect(boot, "", "Do you trust the files in this folder?", 2000).next.trust).toBe(2000);
    expect(detect(boot, "", "Please run /login to authenticate", 2000).next.login).toBe(2000);
    expect(detect(boot, "", "OAuth token has expired.", 2000).next.login).toBe(2000);
    expect(detect(boot, "", "bash: claude: command not found", 2000).next.notFound).toBe(2000);
    expect(
      detect(boot, "", "'claude' is not recognized as an internal or external command", 2000).next
        .notFound,
    ).toBe(2000);
    expect(detect(boot, "", "✓ Read src/retry.ts", 2000).next).toEqual(boot);
  });

  it("the CLI banner ends booting and retires an answered question", () => {
    const asked = detect(boot, "", "Is this a project you created or one you trust?", 2000).next;
    expect(asked.trust).toBe(2000);
    const up = detect(asked, "", "\x1b[38;5;215m✻ Welcome back\x1b[0m claude-opus-5-5", 3000).next;
    expect(up.booting).toBe(false);
    expect(up.ready).toBe(3000);
    expect(up.trust).toBeUndefined();
    // A question raised in the same chunk as the banner stays.
    const both = detect(boot, "", "Welcome to Claude Code\nPlease run /login", 3000).next;
    expect(both.login).toBe(3000);
    expect(both.ready).toBe(3000);
  });

  // Bytes captured from Claude Code 2.1.357 in a PTY: gaps are cursor moves.
  it("reads a banner and a question whose spaces are cursor moves", () => {
    const banner =
      "\x1b[38;5;174m ▐\x1b[48;5;16m▛███▛█\x1b[12G\x1b[39m\x1b[49m\x1b[1mClaude\x1b[19GCode\x1b[24G\x1b[22m\x1b[38;5;248mv2.1.357\x1b[39m\r\r\n";
    const up = detect(boot, "", banner, 3000).next;
    expect(up.ready).toBe(3000);
    expect(up.booting).toBe(false);
    const asked = detect(boot, "", "\x1b[1mTrust\x1b[7Gthis\x1b[12Gfolder?\x1b[22m", 2000).next;
    expect(asked.trust).toBe(2000);
    expect(asked.booting).toBe(true);
    expect(detect(boot, "", "Welcome\x1b[1Cback", 3000).next.ready).toBe(3000);
  });

  it("sees a phrase the PTY cut in two, once", () => {
    const first = detect(boot, "", "✻ Welcome to Cl", 2000);
    expect(first.next.ready).toBeUndefined();
    const second = detect(first.next, first.tail, "aude Code\r\n", 3000);
    expect(second.next.ready).toBe(3000);
    // What is already behind us is not raised again by later output.
    const asked = detect(boot, "", "Do you trust the files in this folder?", 2000);
    const later = detect({ ...asked.next, trust: undefined }, asked.tail, "✓ Read a.ts", 4000);
    expect(later.next.trust).toBeUndefined();
  });

  it("a long boot can be ended by the human, a short one cannot", () => {
    expect(bootOverdue(boot, 1000 + BOOT_OVERRIDE_AFTER_MS - 1)).toBe(false);
    expect(bootOverdue(boot, 1000 + BOOT_OVERRIDE_AFTER_MS)).toBe(true);
    expect(bootOverdue({ ...boot, ready: 1500 }, 1000 + BOOT_OVERRIDE_AFTER_MS)).toBe(false);
    expect(bootOverdue(boot, 1000 + BOOT_TIMEOUT_MS + 1)).toBe(false);
  });

  it("booting is a claim with a deadline", () => {
    expect(isBooting(boot, 1000 + 1)).toBe(true);
    expect(isBooting({ ...boot, ready: 1500 }, 2000)).toBe(false);
    expect(isBooting(boot, 1000 + BOOT_TIMEOUT_MS + 1)).toBe(false);
    expect(isBooting({ booting: false }, 2000)).toBe(false);
  });
});
