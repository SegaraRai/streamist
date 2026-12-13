/** The search query that finds what carries a tag: `tag:name`, quoted when the name has spaces. */
export function tagQuery(name: string): string {
  return /\s/u.test(name) ? `tag:"${name}"` : `tag:${name}`;
}

/** The search page path for a query. */
export function searchPath(query: string): string {
  return `/search?q=${encodeURIComponent(query)}`;
}
