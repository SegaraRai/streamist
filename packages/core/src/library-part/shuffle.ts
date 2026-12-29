import { compareIds } from "../ordering.ts";

/** 32-bit FNV-1a with the finalizer of MurmurHash3; `crates/library/src/shuffle.rs` computes the same. */
function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    value = Math.imul(value ^ text.charCodeAt(index), 0x01000193);
  }
  value = Math.imul(value ^ (value >>> 16), 0x85ebca6b);
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35);
  return (value ^ (value >>> 16)) >>> 0;
}

/**
 * Puts IDs in an order that looks random and depends only on `seed` and the IDs, so every device
 * gets the same one, and an added or removed ID leaves the order of the others as it was.
 */
export function shuffledBySeed(ids: readonly string[], seed: string): string[] {
  return ids
    .map((id) => ({ id, key: hash(`${seed}:${id}`) }))
    .toSorted((left, right) => left.key - right.key || compareIds(left.id, right.id))
    .map(({ id }) => id);
}
