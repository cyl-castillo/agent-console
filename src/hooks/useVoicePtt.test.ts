import { describe, expect, it } from "vitest";

import { isVoiceToggleKey } from "./useVoicePtt";

const key = (code: string, over: Partial<Parameters<typeof isVoiceToggleKey>[0]> = {}) => ({
  code,
  ctrlKey: true,
  metaKey: false,
  shiftKey: true,
  altKey: false,
  ...over,
});

describe("isVoiceToggleKey", () => {
  it("Ctrl+Shift+M and Cmd+Shift+M toggle voice", () => {
    expect(isVoiceToggleKey(key("KeyM"))).toBe(true);
    expect(isVoiceToggleKey(key("KeyM", { ctrlKey: false, metaKey: true }))).toBe(true);
  });

  it("pasting with Ctrl+Shift+V never toggles voice", () => {
    expect(isVoiceToggleKey(key("KeyV"))).toBe(false);
    expect(isVoiceToggleKey(key("KeyV", { ctrlKey: false, metaKey: true }))).toBe(false);
  });

  it("needs the exact chord and ignores key repeat", () => {
    expect(isVoiceToggleKey(key("KeyM", { shiftKey: false }))).toBe(false);
    expect(isVoiceToggleKey(key("KeyM", { ctrlKey: false }))).toBe(false);
    expect(isVoiceToggleKey(key("KeyM", { altKey: true }))).toBe(false);
    expect(isVoiceToggleKey(key("KeyM", { repeat: true }))).toBe(false);
  });
});
