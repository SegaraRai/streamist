export interface PoEntry {
  context: string;
  id: string;
  translation: string;
}

function unquotePo(literal: string): string {
  return JSON.parse(literal) as string;
}

/** Parses non-header entries from a GNU gettext `.po` catalog. */
export function parsePoEntries(source: string): PoEntry[] {
  const entries: PoEntry[] = [];
  let context = "";
  let id = "";
  let translation = "";
  let field: "msgctxt" | "msgid" | "msgstr" | null = null;
  let seenId = false;

  const flush = () => {
    if (seenId && id !== "") {
      entries.push({ context, id, translation });
    }
    context = "";
    id = "";
    translation = "";
    field = null;
    seenId = false;
  };

  for (const rawLine of source.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line === "") {
      flush();
      continue;
    }
    if (line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("msgctxt ")) {
      field = "msgctxt";
      context = unquotePo(line.slice("msgctxt ".length));
    } else if (line.startsWith("msgid ")) {
      field = "msgid";
      seenId = true;
      id = unquotePo(line.slice("msgid ".length));
    } else if (line.startsWith("msgstr ")) {
      field = "msgstr";
      translation = unquotePo(line.slice("msgstr ".length));
    } else if (line.startsWith('"') && field) {
      const value = unquotePo(line);
      if (field === "msgctxt") {
        context += value;
      } else if (field === "msgid") {
        id += value;
      } else {
        translation += value;
      }
    }
  }
  flush();
  return entries;
}

/** The messages of a catalog that have no translation yet. */
export function untranslatedEntries(source: string): PoEntry[] {
  return parsePoEntries(source).filter(({ translation }) => translation.trim() === "");
}
