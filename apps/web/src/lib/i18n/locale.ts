import {
  DEFAULT_LOCALE,
  resolveLocale,
  supportedLocale,
  type Locale,
} from "@streamist/core/locale";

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

/** Whether a public page is for somebody who is signed in, such as to connect an app. */
export function isForAccount(routeId: string | null | undefined): boolean {
  return routeId?.startsWith("/(public)/(web)/oauth/") ?? false;
}

/** Whether a page is for somebody who is yet to sign in. */
export function isBeforeSignIn(routeId: string | null | undefined): boolean {
  return routeId === "/(public)/login" || routeId === "/(public)/(web)/register";
}
