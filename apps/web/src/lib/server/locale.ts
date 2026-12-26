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

/** The language a request asks for in its `Accept-Language` header, before an account says otherwise. */
export function requestLocale(request: Request): Locale {
  return resolveLocale(null, acceptedLanguages(request.headers.get("accept-language")));
}

/** The language of the account that is signed in, or else the one the request asks for. */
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
    // The page says itself what is wrong, in whichever language.
  }
  return requestLocale(request);
}
