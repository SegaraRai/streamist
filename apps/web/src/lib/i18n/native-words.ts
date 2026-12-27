import { msg } from "@lingui/core/macro";

/**
 * Strings rendered directly by the native host outside any webview (system tray icon and taskbar
 * controls). This file is not imported at runtime; `lingui.native.config.ts` extracts these into a
 * dedicated catalog embedded by the native host (`locale` in `apps/native/src-tauri`). Entries must
 * be static strings without interpolation parameters.
 */
export const nativeWords = [
  msg({
    id: "open",
    message: "Open Streamist",
  }),
  msg({
    id: "previous",
    message: "Previous",
  }),
  msg({
    id: "next",
    message: "Next",
  }),
  msg({
    id: "play",
    message: "Play",
  }),
  msg({
    id: "pause",
    message: "Pause",
  }),
  msg({
    id: "quit",
    message: "Quit",
  }),
  msg({
    id: "hiddenTitle",
    message: "Streamist is still running here",
    comment: "Said once by the icon in the notification area, when the window first goes there.",
  }),
  msg({
    id: "hiddenText",
    message: "Click the icon to open it. To quit, right-click it and choose Quit.",
    comment: 'Follows "hiddenTitle", in up to 255 characters. "Quit" is the entry of its menu.',
  }),
];
