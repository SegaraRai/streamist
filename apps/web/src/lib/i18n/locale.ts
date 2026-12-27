import {
  DEFAULT_LOCALE,
  resolveLocale,
  supportedLocale,
  type Locale,
} from "@streamist/core/locale";

/** Returns the supported locale matching `value`, or the default locale. */
export function localeFrom(value: string | null | undefined): Locale {
  return supportedLocale(value) ?? DEFAULT_LOCALE;
}

/** Returns the preferred locale reported by the device before an account locale is loaded. */
export function deviceLocale(
  languages: readonly string[] = typeof navigator === "undefined" ? [] : navigator.languages,
): Locale {
  return resolveLocale(null, languages);
}

/** Whether a public route requires a signed-in account (e.g. OAuth consent pages). */
export function isForAccount(routeId: string | null | undefined): boolean {
  return routeId?.startsWith("/(public)/(web)/oauth/") ?? false;
}

/** Whether a route is for unauthenticated users before sign-in. */
export function isBeforeSignIn(routeId: string | null | undefined): boolean {
  return routeId === "/(public)/login" || routeId === "/(public)/(web)/register";
}
