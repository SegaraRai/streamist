/** Normalizes an artist name for case-, width-, and whitespace-insensitive matching. */
export function artistNameKey(name: string): string {
  return name.normalize("NFKC").replaceAll(/\s+/gu, " ").trim().toLocaleLowerCase("en-US");
}
