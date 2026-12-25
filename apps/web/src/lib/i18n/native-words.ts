import { msg } from "@lingui/core/macro";

/**
 * What the host of the native apps shows by itself, outside of any page: the icon in the
 * notification area and the buttons of the taskbar. Nothing imports this. `lingui.native.config.ts`
 * has these translated in a catalog of their own, which the host embeds and reads by these names
 * (`locale` in `apps/native/src-tauri`). They are whole texts: the host cannot fill in values.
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
    id: "toggle",
    message: "Play/Pause",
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
