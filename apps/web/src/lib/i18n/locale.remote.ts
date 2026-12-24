import { getRequestEvent, query } from "$app/server";
import { z } from "zod";

import { accountLocale, requestLocale } from "#lib/server/locale.ts";

/**
 * The language of a page without the app's data, so that it already renders in it on the server:
 * the account's if the page is `forAccount`, and otherwise the one the browser or app asks for.
 */
export const getPageLocale = query(z.boolean(), async (forAccount) => {
  const event = getRequestEvent();
  return forAccount ? accountLocale(event) : requestLocale(event.request);
});
