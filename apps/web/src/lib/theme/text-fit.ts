function visualTitlePressure(title: string): number {
  const segments = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(title.trim()),
    ({ segment }) => segment,
  );
  const visualLength = segments.reduce(
    (length, character) => length + ((character.codePointAt(0) ?? 0) <= 0xff ? 0.58 : 1),
    0,
  );
  return Math.max(0, Math.min(1, (visualLength - 12) / 36));
}

export function heroTitleStyle(title: string): string {
  const pressure = visualTitlePressure(title);
  const maximum = 6 - pressure * 2.5;
  const fluid = 7 - pressure * 2.75;
  return `--hero-title-max:${maximum.toFixed(2)}rem;--hero-title-fluid:${fluid.toFixed(2)}vw`;
}

export function nowPlayingTitleStyle(title: string): string {
  const pressure = visualTitlePressure(title);
  const minimum = 1.8 - pressure * 0.3;
  const maximum = 3.25 - pressure;
  const fluid = 7 - pressure * 1.5;
  return `--now-playing-title-min:${minimum.toFixed(2)}rem;--now-playing-title-max:${maximum.toFixed(2)}rem;--now-playing-title-fluid:${fluid.toFixed(2)}cqw`;
}
