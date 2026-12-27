export type Shortcut =
  | "toggle-playback"
  | "previous"
  | "next"
  | "seek-back"
  | "seek-forward"
  | "volume-up"
  | "volume-down"
  | "toggle-mute"
  | "toggle-shuffle"
  | "cycle-repeat"
  | "now-playing"
  | "full-player"
  | "queue"
  | "lyrics"
  | "search"
  | "menu"
  | "help";

const PLAIN: Record<string, Shortcut> = {
  " ": "toggle-playback",
  p: "previous",
  n: "next",
  m: "toggle-mute",
  s: "toggle-shuffle",
  r: "cycle-repeat",
  i: "now-playing",
  f: "full-player",
  q: "queue",
  l: "lyrics",
};

// Require Shift for seek/volume so unmodified arrow keys remain available for scrolling and lists.
const SHIFTED: Record<string, Shortcut> = {
  ArrowLeft: "seek-back",
  ArrowRight: "seek-forward",
  ArrowUp: "volume-up",
  ArrowDown: "volume-down",
};

// Match regardless of Shift because these punctuation keys vary by keyboard layout.
const EITHER: Record<string, Shortcut> = {
  "/": "search",
  ".": "menu",
  "?": "help",
};

/** Shortcuts permitted to fire continuously while the key is held down. */
const REPEATING: ReadonlySet<Shortcut> = new Set([
  "seek-back",
  "seek-forward",
  "volume-up",
  "volume-down",
]);

/** Resolves a `KeyboardEvent` to its mapped `Shortcut`, or `undefined` if unbound or ignored. */
export function shortcutFor(
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey" | "repeat">,
): Shortcut | undefined {
  if (event.ctrlKey || event.altKey || event.metaKey) {
    return undefined;
  }
  // Normalize single-character keys to lowercase so Caps Lock does not break letter shortcuts.
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const shortcut = EITHER[key] ?? (event.shiftKey ? SHIFTED : PLAIN)[key];
  return event.repeat && shortcut && !REPEATING.has(shortcut) ? undefined : shortcut;
}
