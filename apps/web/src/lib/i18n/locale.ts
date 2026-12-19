export type Locale = "en" | "ja";

export function localeFrom(value: string | null | undefined): Locale {
  return value?.toLowerCase().startsWith("ja") ? "ja" : "en";
}
