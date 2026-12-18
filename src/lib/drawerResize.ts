/// The arithmetic of resizing the terminal drawer, apart from the component
/// so it can be tested: where a drag puts the drawer's top edge, and what a
/// key on the separator does. Heights are percentages of the Sessions centre.

/// Pointer travel, in px, before a press on the strip counts as a drag: a
/// plain click (or a double-click to reset) must not resize anything.
export const DRAG_SLOP_PX = 3;

/// One arrow key on the separator, in percentage points.
export const KEY_STEP_PCT = 5;

const clamp = (v: number, [min, max]: readonly [number, number]) => Math.max(min, Math.min(max, v));

/// The drawer height a drag asks for. `grabOffset` is how far below the
/// drawer's top edge the strip was pressed: the edge follows the pointer from
/// there, so pressing the middle of the strip does not move it by itself.
export function pctFromPointer(
  pointerY: number,
  grabOffset: number,
  centre: { bottom: number; height: number },
  limits: readonly [number, number],
): number | null {
  if (centre.height <= 0) return null;
  const top = pointerY - grabOffset;
  return clamp(((centre.bottom - top) / centre.height) * 100, limits);
}

/// The drawer height a key on the separator asks for, or null when the key is
/// not one of its own. Up grows the terminal (its top edge goes up), Down
/// shrinks it; Home and End go to the smallest and the largest.
export function pctFromKey(
  key: string,
  current: number,
  limits: readonly [number, number],
): number | null {
  switch (key) {
    case "ArrowUp":
      return clamp(current + KEY_STEP_PCT, limits);
    case "ArrowDown":
      return clamp(current - KEY_STEP_PCT, limits);
    case "Home":
      return limits[0];
    case "End":
      return limits[1];
    default:
      return null;
  }
}
