import { DEFAULT_LOCALE, resolveLocale, supportedLocale, type Locale } from "@streamist/core";

export type { Locale };

/** The supported language a tag names, or the default one. */
export function localeFrom(value: string | null | undefined): Locale {
  return supportedLocale(value) ?? DEFAULT_LOCALE;
}

/** The language this device asks for, before an account says otherwise. */
export function deviceLocale(
  languages: readonly string[] = typeof navigator === "undefined" ? [] : navigator.languages,
): Locale {
  return resolveLocale(null, languages);
}
