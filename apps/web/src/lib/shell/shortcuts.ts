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

// Plain arrow keys scroll the page and walk lists.
const SHIFTED: Record<string, Shortcut> = {
  ArrowLeft: "seek-back",
  ArrowRight: "seek-forward",
  ArrowUp: "volume-up",
  ArrowDown: "volume-down",
};

// Whether these need Shift depends on the keyboard layout.
const EITHER: Record<string, Shortcut> = {
  "/": "search",
  ".": "menu",
  "?": "help",
};

/** Shortcuts that go on while their key is held down. */
const REPEATING: ReadonlySet<Shortcut> = new Set([
  "seek-back",
  "seek-forward",
  "volume-up",
  "volume-down",
]);

/** The shortcut of a key press, wherever it was made. */
export function shortcutFor(
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey" | "repeat">,
): Shortcut | undefined {
  if (event.ctrlKey || event.altKey || event.metaKey) {
    return undefined;
  }
  // With Caps Lock, letters arrive in upper case.
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const shortcut = EITHER[key] ?? (event.shiftKey ? SHIFTED : PLAIN)[key];
  return event.repeat && shortcut && !REPEATING.has(shortcut) ? undefined : shortcut;
}
