import type { PlaybackWakeups } from "@streamist/player/connect";

/** Subscribes to browser online, focus, and visibility events to wake up playback connections. */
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
