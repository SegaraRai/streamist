/** Returns whether a downward sheet drag (`offset` px, `velocity` px/ms) should dismiss a sheet of `height` px. */
export function closesSheet(offset: number, velocity: number, height: number): boolean {
  return velocity > 0.5 || (velocity > -0.2 && offset > height * 0.3);
}
