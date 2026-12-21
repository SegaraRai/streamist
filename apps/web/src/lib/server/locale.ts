import { acceptedLanguages, resolveLocale, type Locale } from "@streamist/core";

/** The language a request asks for in its `Accept-Language` header, before an account says otherwise. */
export function requestLocale(request: Request): Locale {
  return resolveLocale(null, acceptedLanguages(request.headers.get("accept-language")));
}
