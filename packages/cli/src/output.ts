import pc from "picocolors";

export type Column<T> = { header: string; value: (row: T) => string | number | null | undefined };

/** Prints JSON with --json, otherwise an aligned table. */
export class Output {
  readonly json: boolean;

  constructor(json: boolean) {
    this.json = json;
  }

  data(value: unknown, human?: () => void) {
    if (this.json || !human) {
      process.stdout.write(JSON.stringify(value, null, this.json ? 2 : undefined) + "\n");
    } else {
      human();
    }
  }

  table<T>(rows: readonly T[], columns: Column<T>[], empty = "Nothing found.") {
    if (rows.length === 0) {
      process.stderr.write(pc.dim(empty) + "\n");
      return;
    }
    const cells = rows.map((row) => columns.map((column) => String(column.value(row) ?? "")));
    const widths = columns.map((column, index) =>
      Math.max(
        displayWidth(column.header),
        ...cells.map((line) => displayWidth(line[index] ?? "")),
      ),
    );
    const line = (values: string[]) =>
      values
        .map((value, index) =>
          index === values.length - 1
            ? value
            : value + " ".repeat(widths[index]! - displayWidth(value)),
        )
        .join("  ");
    process.stdout.write(pc.bold(line(columns.map((column) => column.header))) + "\n");
    for (const values of cells) {
      process.stdout.write(line(values) + "\n");
    }
  }

  fields(entries: Array<[string, unknown]>) {
    const width = Math.max(...entries.map(([key]) => key.length));
    for (const [key, value] of entries) {
      if (value === undefined) {
        continue;
      }
      const text = typeof value === "string" ? value : JSON.stringify(value);
      process.stdout.write(pc.dim(key.padEnd(width)) + "  " + text + "\n");
    }
  }

  info(message: string) {
    process.stderr.write(message + "\n");
  }

  success(message: string) {
    process.stderr.write(pc.green("✓ ") + message + "\n");
  }

  warn(message: string) {
    process.stderr.write(pc.yellow("! ") + message + "\n");
  }
}

/** Terminal columns for a string, counting East Asian wide characters as two. */
export function displayWidth(value: string): number {
  let width = 0;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    width +=
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x20000 && code <= 0x3fffd)
        ? 2
        : 1;
  }
  return width;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) {
    return "";
  }
  const units = ["B", "KiB", "MiB", "GiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? String(value) : value.toFixed(1)} ${units[unit]}`;
}
