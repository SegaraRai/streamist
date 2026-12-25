/** Whether a sheet pulled down by `offset` pixels at `velocity` pixels a millisecond closes. */
export function closesSheet(offset: number, velocity: number, height: number): boolean {
  return velocity > 0.5 || (velocity > -0.2 && offset > height * 0.3);
}
