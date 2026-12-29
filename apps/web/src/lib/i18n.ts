import { setupI18n, type I18n, type MessageDescriptor, type Messages } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { DEFAULT_LOCALE, LOCALES, type Locale } from "@streamist/core/locale";
import { EDIT_CONFLICT } from "@streamist/core/primitives";

import { deviceLocale, localeFrom } from "./i18n/locale.ts";
import { messages as en } from "./i18n/locales/en.ts";
import { messages as ja } from "./i18n/locales/ja.ts";

export { deviceLocale, localeFrom };

export const catalogs = {
  en,
  ja,
} satisfies Record<Locale, Messages>;

const localeI18n = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    setupI18n({
      locale,
      messages: {
        [locale]: catalogs[locale],
      },
    }),
  ]),
) as Record<Locale, I18n>;

export const appI18n = setupI18n({
  locale: DEFAULT_LOCALE,
  messages: catalogs,
});

export function activateLocale(locale: Locale): void {
  appI18n.activate(locale);
}

export function translate(
  locale: string | null | undefined,
  descriptor: MessageDescriptor,
): string {
  return localeI18n[localeFrom(locale)]._(descriptor);
}

export const localeStorageKey = "streamist:locale";

/** Activates a locale in the UI without persisting it to localStorage. */
export function showLocale(locale: string): void {
  const normalized = localeFrom(locale);
  activateLocale(normalized);
  document.documentElement.lang = normalized;
}

/** Activates an account's locale and persists it in localStorage for pre-auth pages. */
export function applyLocale(locale: string): void {
  const normalized = localeFrom(locale);
  showLocale(normalized);
  localStorage.setItem(localeStorageKey, normalized);
}

/** Returns the last persisted account locale on this device, or falls back to the device locale. */
export function storedLocale(
  storage: Pick<Storage, "getItem"> = localStorage,
  languages?: readonly string[],
): Locale {
  const stored = storage.getItem(localeStorageKey);
  return stored ? localeFrom(stored) : deviceLocale(languages);
}

/** Returns the locale currently active on the document. */
export function currentLocale(): Locale {
  return localeFrom(typeof document === "undefined" ? null : document.documentElement.lang);
}

export type UiMessage = MessageDescriptor | string;

export class LocalizedError extends Error {
  readonly descriptor: MessageDescriptor;

  constructor(descriptor: MessageDescriptor) {
    super();

    this.descriptor = descriptor;
  }

  override get message(): string {
    return translate(currentLocale(), this.descriptor);
  }
}

export function errorMessage(error: unknown, fallback: MessageDescriptor): UiMessage {
  if (error instanceof LocalizedError) {
    return error.descriptor;
  }
  return error instanceof Error ? error.message : fallback;
}

export function apiErrorMessage(error: unknown, status: number): MessageDescriptor {
  const code = JSON.stringify(error ?? "").toLowerCase();
  if (/service[_ -]?not[_ -]?ready/u.test(code)) {
    return msg`Media processing is temporarily unavailable.`;
  }
  if (/limit[_ -]?exceeded/u.test(code)) {
    return msg`This exceeds a service limit.`;
  }
  if (status === 401 || /unauthorized|session.*expired/u.test(code)) {
    return msg`Your session has expired. Sign in again.`;
  }
  if (status === 403 || /forbidden/u.test(code)) {
    return msg`You do not have permission to do that.`;
  }
  if (status === 404 || /not[_ -]?found/u.test(code)) {
    return msg`The requested item was not found.`;
  }
  if (code.includes(EDIT_CONFLICT)) {
    return msg`This was changed on another device, so your changes were not saved.`;
  }
  if (status === 409 || /conflict|revision/u.test(code)) {
    return msg`The library changed elsewhere. Refresh and try again.`;
  }
  if (status === 400 || /validation|invalid/u.test(code)) {
    return msg`Some submitted information is invalid.`;
  }
  if (status === 429) {
    return msg`Too many requests. Try again shortly.`;
  }
  if (status >= 500) {
    return msg`The server could not complete the request.`;
  }
  return msg`Request failed (${String(status)})`;
}

export function errorCodeMessage(code: string | null | undefined): MessageDescriptor {
  const normalized = code?.toLowerCase() ?? "";
  if (/service[_ -]?not[_ -]?ready/u.test(normalized)) {
    return msg`Media processing is temporarily unavailable.`;
  }
  if (/limit[_ -]?exceeded/u.test(normalized)) {
    return msg`This exceeds a service limit.`;
  }
  if (/unauthorized|session.*expired/u.test(normalized)) {
    return msg`Your session has expired. Sign in again.`;
  }
  if (/forbidden/u.test(normalized)) {
    return msg`You do not have permission to do that.`;
  }
  if (/not[_ -]?found/u.test(normalized)) {
    return msg`The requested item was not found.`;
  }
  if (/conflict|revision/u.test(normalized)) {
    return msg`The library changed elsewhere. Refresh and try again.`;
  }
  if (/embedded_cue_encoding_ambiguous/u.test(normalized)) {
    return msg`Choose the text encoding of the embedded CUE sheet to continue.`;
  }
  if (/embedded_cue_out_of_range/u.test(normalized)) {
    return msg`The embedded CUE sheet points past the end of the audio.`;
  }
  if (/embedded_cue_invalid/u.test(normalized)) {
    return msg`The embedded CUE sheet could not be read.`;
  }
  if (/validation|invalid/u.test(normalized)) {
    return msg`Some submitted information is invalid.`;
  }
  if (/transform[_ -]?failed|container.*failed|media.*process/u.test(normalized)) {
    return msg`Media processing failed.`;
  }
  return msg`The change was rejected.`;
}
