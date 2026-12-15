/**
 * Pure viewport & orientation helpers for auto-rotating mobile phones into landscape
 * across all screens (Title, Leaderboard, Modals, and active flight).
 */

export function shouldAutoRotateMobile(
  viewportWidth: number,
  viewportHeight: number,
  isTouchDevice: boolean
): boolean {
  if (viewportWidth <= 0 || viewportHeight <= 0) return false;
  const isPortrait = viewportHeight > viewportWidth;
  if (!isPortrait) return false;
  // Auto-rotate phones (<= 640px wide in portrait) or touch handsets (<= 767px wide in portrait)
  return viewportWidth <= 640 || (isTouchDevice && viewportWidth <= 767);
}

/**
 * Converts pointer deltas measured in screen coordinates (`clientX/Y`) into the
 * local coordinate space of `.app-viewport`.
 *
 * When `.app-viewport` is rotated +90deg clockwise (`rotate(90deg) translateY(-100%)`):
 * - screen +X points toward landscape UP (-localY)
 * - screen +Y points toward landscape RIGHT (+localX)
 */
export function mapRotatedPointerDelta(
  screenDx: number,
  screenDy: number,
  isRotated90Cw: boolean
): { dx: number; dy: number } {
  if (!isRotated90Cw) {
    return { dx: screenDx, dy: screenDy };
  }
  return {
    dx: screenDy === 0 ? 0 : screenDy,
    dy: screenDx === 0 ? 0 : -screenDx,
  };
}
