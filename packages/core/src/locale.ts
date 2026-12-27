/** The languages Streamist is translated into, by their BCP 47 language subtag. */
export const LOCALES = ["en", "ja"] as const;

export type Locale = (typeof LOCALES)[number];

/** Fallback locale when no preferred device language is supported. */
export const DEFAULT_LOCALE = "en" satisfies Locale;

/** The account setting that follows each device's language. */
export const AUTO_LOCALE = "auto";

export const LOCALE_NAME_MAP = {
  en: "English",
  ja: "日本語",
} as const satisfies Readonly<Record<Locale, string>>;

/** Persisted account locale setting: an explicit locale or `"auto"`. */
type LocaleSetting = Locale | typeof AUTO_LOCALE;

/** Extracts a supported `Locale` from a language tag such as `ja-JP` or `en_US`, or returns null. */
export function supportedLocale(tag: string | null | undefined): Locale | null {
  const language = tag?.trim().toLowerCase().split(/[-_]/u)[0];
  return LOCALES.find((locale) => locale === language) ?? null;
}

/** Parses `"auto"` or a supported locale tag; returns null if unrecognized. */
export function localeSetting(value: string | null | undefined): LocaleSetting | null {
  return value?.trim().toLowerCase() === AUTO_LOCALE ? AUTO_LOCALE : supportedLocale(value);
}

/** Parses an `Accept-Language` header into language tags ordered by descending q-weight. */
export function acceptedLanguages(header: string | null | undefined): string[] {
  return (header ?? "")
    .split(",")
    .map((part, index) => {
      const [tag = "", ...parameters] = part.split(";").map((piece) => piece.trim());
      const q = parameters.find((parameter) => parameter.startsWith("q="));
      const weight = q ? Number(q.slice(2)) : 1;
      return { tag, weight: Number.isFinite(weight) ? weight : 0, index };
    })
    .filter(({ tag, weight }) => tag && tag !== "*" && weight > 0)
    .toSorted((left, right) => right.weight - left.weight || left.index - right.index)
    .map(({ tag }) => tag);
}

/**
 * Resolves the UI locale from the account setting and device language preferences,
 * falling back to `DEFAULT_LOCALE`.
 */
export function resolveLocale(
  setting: string | null | undefined,
  preferred: readonly string[] = [],
): Locale {
  const chosen = localeSetting(setting);
  if (chosen && chosen !== AUTO_LOCALE) {
    return chosen;
  }
  for (const tag of preferred) {
    const locale = supportedLocale(tag);
    if (locale) {
      return locale;
    }
  }
  return DEFAULT_LOCALE;
}
