import { unscopedPath } from "#platform/scope";

// Native URLs prefix the application path with account and profile scope segments. Strip the
// scope prefix for SvelteKit route matching while keeping the scoped URL visible to the page.
export const reroute = ({ url }: { url: URL }): string | undefined => unscopedPath(url.pathname);
