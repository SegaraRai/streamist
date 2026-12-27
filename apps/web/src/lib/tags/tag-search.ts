/** Formats a `tag:` search filter, quoting `name` if it contains whitespace. */
export function tagQuery(name: string): string {
  return /\s/u.test(name) ? `tag:"${name}"` : `tag:${name}`;
}

/** Builds the `/search` route path for a query string. */
export function searchPath(query: string): string {
  return `/search?q=${encodeURIComponent(query)}`;
}
