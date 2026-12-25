export const LIBRARY_QUERY_MAX_LENGTH = 10_000;

/** Words outside quotes and comments that only a statement that writes or changes the schema uses. */
const WRITING_WORDS = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "REPLACE",
  "CREATE",
  "DROP",
  "ALTER",
  "ATTACH",
  "DETACH",
  "PRAGMA",
  "VACUUM",
  "REINDEX",
  "ANALYZE",
]);

/**
 * Why a query cannot run, or null: it must be one SELECT or WITH statement that only reads.
 * A WITH statement can end in INSERT, UPDATE or DELETE, so words that write are refused too.
 * Anything that still writes is rolled back; the platform refuses PRAGMA query_only, so this check
 * and that rollback are the two guards.
 */
export function libraryQueryError(sql: string): string | null {
  if (sql.length > LIBRARY_QUERY_MAX_LENGTH) {
    return `The query is longer than ${String(LIBRARY_QUERY_MAX_LENGTH)} characters.`;
  }
  let index = 0;
  let firstWord: string | null = null;
  let writes = false;
  let ended = false;
  while (index < sql.length) {
    const char = sql[index]!;
    const next = sql[index + 1];
    if (char === "-" && next === "-") {
      const end = sql.indexOf("\n", index);
      index = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = sql.indexOf("*/", index + 2);
      if (end === -1) {
        return "A comment is not closed.";
      }
      index = end + 2;
      continue;
    }
    if (/\s/u.test(char)) {
      index += 1;
      continue;
    }
    if (ended) {
      return "Send one statement at a time.";
    }
    if (char === ";") {
      ended = true;
      index += 1;
      continue;
    }
    const closing = { "'": "'", '"': '"', "`": "`", "[": "]" }[char];
    if (closing) {
      firstWord ??= "";
      let end = index + 1;
      for (;;) {
        end = sql.indexOf(closing, end);
        if (end === -1) {
          return "A quoted string or name is not closed.";
        }
        // A doubled quote stands for itself inside the quotes.
        if (closing !== "]" && sql[end + 1] === closing) {
          end += 2;
          continue;
        }
        break;
      }
      index = end + 1;
      continue;
    }
    const word = /^[a-z_][a-z0-9_$]*/iu.exec(sql.slice(index))?.[0];
    if (word) {
      const upper = word.toUpperCase();
      firstWord ??= upper;
      const rest = sql.slice(index + word.length);
      // REPLACE is also a function; only REPLACE INTO writes.
      if (
        WRITING_WORDS.has(upper) &&
        (upper !== "REPLACE" || /^(?:\s|\/\*[\s\S]*?\*\/|--[^\n]*\n)*INTO\b/iu.test(rest))
      ) {
        writes = true;
      }
      index += word.length;
      continue;
    }
    firstWord ??= "";
    index += 1;
  }
  if (firstWord === null) {
    return "The query is empty.";
  }
  if (firstWord !== "SELECT" && firstWord !== "WITH") {
    return "Only a SELECT or WITH statement can run.";
  }
  if (writes) {
    return "The query can only read.";
  }
  return null;
}
