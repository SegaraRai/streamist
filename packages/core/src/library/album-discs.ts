import type { AlbumDisc } from "./entities.ts";

/** Remaps a source album's disc number (`from`) to a target album's disc number (`to`). */
export interface DiscNumberChange {
  readonly from: number;
  readonly to: number;
}

/** Returns a lookup function mapping each source disc number to its target disc number (unchanged if omitted). */
export function discRenumbering(
  changes: readonly DiscNumberChange[],
): (discNumber: number) => number {
  const numbers = new Map(changes.map(({ from, to }) => [from, to]));
  return (discNumber) => numbers.get(discNumber) ?? discNumber;
}

/** Combines the remappings of two successive merges, `first` and then `next`, into one. */
export function chainDiscNumbers(
  first: readonly DiscNumberChange[],
  next: readonly DiscNumberChange[],
): DiscNumberChange[] {
  const renumber = discRenumbering(next);
  const renumbered = new Set(first.map(({ from }) => from));
  return [
    ...first.map(({ from, to }) => ({
      from,
      to: renumber(to),
    })),
    ...next.filter(({ from }) => !renumbered.has(from)),
  ];
}

/**
 * Merges renumbered source discs into the target album's discs. When both albums define metadata
 * for the same disc number, the target's title and catalog number take precedence and source fields
 * fill missing values; `lost` contains conflicting source values that were dropped, keyed by the
 * target disc number.
 */
export function mergeDiscs(
  kept: readonly AlbumDisc[],
  merged: readonly AlbumDisc[],
  changes: readonly DiscNumberChange[],
): { discs: AlbumDisc[]; lost: AlbumDisc[] } {
  const renumber = discRenumbering(changes);
  const discs = new Map(kept.map((disc) => [disc.discNumber, disc]));
  const lost: AlbumDisc[] = [];
  for (const { discNumber: from, title, catalog } of merged) {
    const discNumber = renumber(from);
    const taken = discs.get(discNumber);
    const disc = {
      discNumber,
      title: taken?.title ?? title,
      catalog: taken?.catalog ?? catalog,
    };
    discs.set(discNumber, disc);
    const dropped = {
      discNumber,
      title: title === disc.title ? null : title,
      catalog: catalog === disc.catalog ? null : catalog,
    };
    if (dropped.title !== null || dropped.catalog !== null) {
      lost.push(dropped);
    }
  }
  return {
    discs: [...discs.values()].toSorted((left, right) => left.discNumber - right.discNumber),
    lost,
  };
}
