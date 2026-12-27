import { acceptedLanguages, resolveLocale, type Locale } from "@streamist/core/locale";
import type { RequestEvent } from "@sveltejs/kit";
import { z } from "zod";

import { localeFrom } from "#lib/i18n/locale.ts";

import { pageRequest } from "./page-api.ts";

const AccountSchema = z.object({
  data: z.object({
    user: z.object({
      locale: z.string(),
    }),
  }),
});

/** Resolves the preferred locale from the request's `Accept-Language` header. */
export function requestLocale(request: Request): Locale {
  return resolveLocale(null, acceptedLanguages(request.headers.get("accept-language")));
}

/** Returns the signed-in account's configured locale, falling back to the request's `Accept-Language` header. */
export function accountLocale(event: Pick<RequestEvent, "request" | "locals">): Promise<Locale> {
  return (event.locals.accountLocale ??= readAccountLocale(event.request));
}

async function readAccountLocale(request: Request): Promise<Locale> {
  try {
    const response = await pageRequest("/api/session");
    if (response?.ok) {
      const { data } = AccountSchema.parse(await response.json());
      return localeFrom(data.user.locale);
    }
  } catch {
    // Fall back to request locale on session lookup errors; the page renders its own error state.
  }
  return requestLocale(request);
}
