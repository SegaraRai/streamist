import type { PlaybackWakeups } from "@streamist/player/connect";

/** A page's: its network came back, or the user came back to it. */
export const pageWakeups: PlaybackWakeups = ({ reconnect, focus }) => {
  const visible = () => {
    if (document.visibilityState === "visible") {
      reconnect();
      focus();
    }
  };
  window.addEventListener("online", reconnect);
  window.addEventListener("focus", focus);
  document.addEventListener("visibilitychange", visible);
  return () => {
    window.removeEventListener("online", reconnect);
    window.removeEventListener("focus", focus);
    document.removeEventListener("visibilitychange", visible);
  };
};
