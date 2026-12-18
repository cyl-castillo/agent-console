import { describe, expect, it } from "vitest";

import { altScreenLeftOn, resetAfterReplay } from "./terminalReplay";

const INPUT_OFF = "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?2004l";
const PEN_RESET = "\x1b[0m\x1b(B\x0f";

describe("altScreenLeftOn", () => {
  it("is null for plain text and for an empty scrollback", () => {
    expect(altScreenLeftOn("")).toBeNull();
    expect(altScreenLeftOn("$ claude\r\nhello\r\n")).toBeNull();
  });

  it("is null when other modes are on but the alt-screen never was", () => {
    expect(altScreenLeftOn("\x1b[?1003h\x1b[?2004h\x1b[?25l$ claude\r\n")).toBeNull();
  });

  it("names the mode the scrollback ends inside", () => {
    expect(altScreenLeftOn("$ vim\r\n\x1b[?1049hfile")).toBe("1049");
    expect(altScreenLeftOn("\x1b[?47hfile")).toBe("47");
    expect(altScreenLeftOn("\x1b[?1047hfile")).toBe("1047");
  });

  it("is null once the program left the alt-screen", () => {
    expect(altScreenLeftOn("\x1b[?1049hfile\x1b[?1049l$ ")).toBeNull();
  });

  it("follows the last switch", () => {
    expect(altScreenLeftOn("\x1b[?1049ha\x1b[?1049lb\x1b[?1049hc")).toBe("1049");
  });

  it("reads a mode given together with others", () => {
    expect(altScreenLeftOn("\x1b[?1049;2004hfile")).toBe("1049");
    expect(altScreenLeftOn("\x1b[?1049hfile\x1b[?2004;1049l")).toBeNull();
  });

  it("is null after a full reset, which goes back to the normal screen", () => {
    expect(altScreenLeftOn("\x1b[?1049hfile\x1bc$ ")).toBeNull();
    expect(altScreenLeftOn("\x1bc\x1b[?1049hfile")).toBe("1049");
  });

  it("does not take a longer number that contains one of the modes for it", () => {
    expect(altScreenLeftOn("\x1b[?10490h\x1b[?147h")).toBeNull();
  });
});

describe("resetAfterReplay", () => {
  it("leaves the cursor alone when the replay ended on the normal screen", () => {
    // `?1049l` on the normal screen restores a cursor nobody saved: the
    // top-left corner, on top of the scrollback just replayed.
    const reset = resetAfterReplay("$ claude\r\nhello\r\n");
    expect(reset).toBe(`${INPUT_OFF}${PEN_RESET}`);
    expect(reset).not.toContain("1049");
  });

  it("leaves the alt-screen the way it was entered", () => {
    expect(resetAfterReplay("\x1b[?1049hfile")).toBe(`${INPUT_OFF}\x1b[?1049l${PEN_RESET}`);
    expect(resetAfterReplay("\x1b[?47hfile")).toBe(`${INPUT_OFF}\x1b[?47l${PEN_RESET}`);
  });
});
