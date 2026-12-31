import { InvalidArgumentError } from "@commander-js/extra-typings";

/** The most downloads or conversions that one command runs at once. */
export const MAX_PARALLEL = 16;

export function positiveInt(value: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new InvalidArgumentError("Expected a positive integer.");
  }
  return number;
}

/** Reads an integer from 1 to `max`. */
export function intUpTo(max: number) {
  return (value: string): number => {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > max) {
      throw new InvalidArgumentError(`Expected an integer from 1 to ${String(max)}.`);
    }
    return number;
  };
}

export function nonNegativeInt(value: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new InvalidArgumentError("Expected a non-negative integer.");
  }
  return number;
}

/** Collects repeated `--disc` options, each written as `from:to`. */
export function collectDiscNumbers(
  value: string,
  previous: {
    from: number;
    to: number;
  }[],
) {
  const [, from, to] = /^([1-9]\d*):([1-9]\d*)$/u.exec(value) ?? [];
  if (!from || !to) {
    throw new InvalidArgumentError("Expected a disc mapping in <from>:<to> format, such as 1:2.");
  }
  if (previous.some((change) => change.from === Number(from))) {
    throw new InvalidArgumentError(`Duplicate source disc number: ${from}.`);
  }
  return [
    ...previous,
    {
      from: Number(from),
      to: Number(to),
    },
  ];
}

/**
 * Collects repeated `--set` options: `key=text` sets a string, `key:=json` a typed value
 * (numbers, null, arrays, objects).
 */
export function collectSet(value: string, previous: Record<string, unknown> = {}) {
  const typed = /^([A-Za-z][A-Za-z0-9]*):=(.*)$/su.exec(value);
  const text = /^([A-Za-z][A-Za-z0-9]*)=(.*)$/su.exec(value);
  if (typed) {
    try {
      return { ...previous, [typed[1]!]: JSON.parse(typed[2]!) as unknown };
    } catch {
      throw new InvalidArgumentError(`Invalid JSON for ${typed[1]!}.`);
    }
  }
  if (text) {
    return { ...previous, [text[1]!]: text[2]! };
  }
  throw new InvalidArgumentError("Expected key=text or key:=json.");
}

export function parseJsonObject(value: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new InvalidArgumentError("Expected a JSON object.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new InvalidArgumentError("Expected a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

/** Merges `--patch JSON` with `--set` pairs; `--set` wins. */
export function buildPatch(options: {
  patch?: Record<string, unknown>;
  set?: Record<string, unknown>;
}) {
  const patch = { ...options.patch, ...options.set };
  if (Object.keys(patch).length === 0) {
    throw new InvalidArgumentError("Give --set key=value or --patch JSON.");
  }
  return patch;
}

/** Parses a JSON array option value. */
export function parseJsonArray(value: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new InvalidArgumentError("Expected a JSON array");
  }
  if (!Array.isArray(parsed)) {
    throw new InvalidArgumentError("Expected a JSON array");
  }
  return parsed;
}
