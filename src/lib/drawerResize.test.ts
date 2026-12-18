import { describe, expect, it } from "vitest";
import { KEY_STEP_PCT, pctFromKey, pctFromPointer } from "./drawerResize";

const LIMITS = [25, 90] as const;
// A centre 1000 px tall whose bottom is at y = 1000: 1 % is 10 px.
const centre = { bottom: 1000, height: 1000 };

describe("pctFromPointer", () => {
  it("keeps the height when the strip is pressed and the pointer has not travelled", () => {
    // Drawer at 40 %: its top edge is at y = 600; pressed 14 px below it.
    expect(pctFromPointer(614, 14, centre, LIMITS)).toBeCloseTo(40, 6);
  });

  it("moves the top edge by exactly what the pointer travelled", () => {
    expect(pctFromPointer(614 - 120, 14, centre, LIMITS)).toBeCloseTo(52, 6);
    expect(pctFromPointer(614 + 120, 14, centre, LIMITS)).toBeCloseTo(28, 6);
  });

  it("stops at the limits", () => {
    expect(pctFromPointer(990, 14, centre, LIMITS)).toBe(25);
    expect(pctFromPointer(0, 14, centre, LIMITS)).toBe(90);
  });

  it("has no answer for a centre with no height", () => {
    expect(pctFromPointer(10, 0, { bottom: 0, height: 0 }, LIMITS)).toBeNull();
  });
});

describe("pctFromKey", () => {
  it("grows on Up and shrinks on Down by one step", () => {
    expect(pctFromKey("ArrowUp", 40, LIMITS)).toBe(40 + KEY_STEP_PCT);
    expect(pctFromKey("ArrowDown", 40, LIMITS)).toBe(40 - KEY_STEP_PCT);
  });

  it("stops at the limits", () => {
    expect(pctFromKey("ArrowUp", 88, LIMITS)).toBe(90);
    expect(pctFromKey("ArrowDown", 27, LIMITS)).toBe(25);
  });

  it("goes to the smallest on Home and the largest on End", () => {
    expect(pctFromKey("Home", 40, LIMITS)).toBe(25);
    expect(pctFromKey("End", 40, LIMITS)).toBe(90);
  });

  it("leaves every other key alone", () => {
    expect(pctFromKey("Enter", 40, LIMITS)).toBeNull();
    expect(pctFromKey("Tab", 40, LIMITS)).toBeNull();
    expect(pctFromKey("a", 40, LIMITS)).toBeNull();
  });
});
