import { getRequestEvent, query } from "$app/server";

import { requestLocale } from "#lib/server/locale.ts";

/**
 * The language the browser or app asks for, so that pages without an account already render in
 * it on the server.
 */
export const getRequestLocale = query(async () => requestLocale(getRequestEvent().request));
