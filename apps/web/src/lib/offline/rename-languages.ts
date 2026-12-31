type Fields = Record<string, unknown>;

const RENAMED: Readonly<Record<string, string>> = {
  album: "titleLanguage",
  artist: "nameLanguage",
  track: "titleLanguage",
};

function rename(fields: Fields, kind: string): void {
  const name = RENAMED[kind];
  if (name && "language" in fields) {
    fields[name] = fields.language;
    delete fields.language;
  }
}

/** Renames `language` of a saved entity, in place. */
export function renameEntityLanguage(entity: object): void {
  const fields = entity as Fields;
  rename(fields, String(fields.entityType));
}

/** Renames `language` in an edit that has not been sent yet, in place. */
export function renameEditedLanguage(command: object): void {
  const { type, patch } = command as { type?: unknown; patch?: Fields };
  const [kind, action] = String(type).split(".");
  if (kind && action === "update" && patch) {
    rename(patch, kind);
  }
}
