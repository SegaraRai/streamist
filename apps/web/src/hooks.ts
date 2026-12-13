import { unscopedPath } from "#platform/scope";

// Native URLs carry their account and profile ahead of the application path. The route tree is
// shared with the browser; the URL the page sees keeps its scope.
export const reroute = ({ url }: { url: URL }): string | undefined => unscopedPath(url.pathname);
