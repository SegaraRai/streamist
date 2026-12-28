import type { SendRequest } from "@streamist/client/api-transport";

/** Sends a request to the API. */
export const sendRequest: SendRequest = (url, init) => fetch(url, init);
