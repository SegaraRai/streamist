const NUMBERED = /^(?:(\d{1,2})-)?(\d{1,3})(?!\d)/u;

/**
 * Infers fallback disc and track numbers for untagged audio files imported without a CUE sheet.
 * Uses leading filename prefixes (e.g. `"2-05 Title"`) when every file has a unique number;
 * otherwise falls back to sorted filename order. A single file is numbered only if prefixed with
 * a leading zero (to avoid misreading numeric titles); `0` leaves it unnumbered.
 */
export function numberAudioFiles(filenames: readonly string[]): {
  discNumber: number;
  trackNumber: number;
}[] {
  if (filenames.length === 1) {
    const number = /^0\d{1,2}(?!\d)/u.exec(filenames[0]!)?.[0];
    return [
      {
        discNumber: 1,
        trackNumber: Number(number ?? 0),
      },
    ];
  }
  const named = filenames.map((filename) => {
    const match = NUMBERED.exec(filename);
    if (!match) {
      return null;
    }
    return {
      discNumber: Math.max(1, Number(match[1] ?? 1)),
      trackNumber: Number(match[2]),
    };
  });
  const numbers = named.flatMap((number) => (number ? [number] : []));
  const distinct = new Set(
    numbers.map(({ discNumber, trackNumber }) => `${String(discNumber)}-${String(trackNumber)}`),
  );
  if (distinct.size === filenames.length) {
    return numbers;
  }
  const order = [...filenames.keys()].toSorted(
    (left, right) =>
      filenames[left]!.localeCompare(filenames[right]!, "en", { numeric: true }) || left - right,
  );
  return filenames.map((_, index) => ({
    discNumber: 1,
    trackNumber: order.indexOf(index) + 1,
  }));
}
