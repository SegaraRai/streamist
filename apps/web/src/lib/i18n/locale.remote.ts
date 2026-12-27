import { getRequestEvent, query } from "$app/server";
import { z } from "zod";

import { accountLocale, requestLocale } from "#lib/server/locale.ts";

/**
 * Resolves the SSR locale for pages without full app bootstrap data: uses the signed-in account's
 * locale when `forAccount` is true, otherwise falls back to the request's `Accept-Language` header.
 */
export const getPageLocale = query(z.boolean(), async (forAccount) => {
  const event = getRequestEvent();
  return forAccount ? accountLocale(event) : requestLocale(event.request);
});
