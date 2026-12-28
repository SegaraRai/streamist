/**
 * Measures how the library behaves as it grows, over synthetic libraries of the given sizes:
 *
 *   vp run @streamist/api#scale 10000 100000
 *
 * Times are of Node.js on this computer and only compare with each other; sizes carry over to
 * Cloudflare. 100,000 tracks take a few minutes.
 */

import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { parseArgs } from "node:util";

import type { Measurement } from "./scale/measure.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { child: { type: "boolean", default: false } },
});
const sizes = (positionals.length > 0 ? positionals : ["10000"]).map(Number);
if (!sizes.every((size) => Number.isSafeInteger(size) && size > 0)) {
  throw new Error("Give the numbers of tracks to measure, such as 10000 100000");
}

if (values.child) {
  // Durable Objects are run by the code that measures them; only their base class is missing.
  registerHooks({
    resolve: (specifier, context, next) =>
      specifier === "cloudflare:workers"
        ? {
            url: "data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}",
            shortCircuit: true,
          }
        : next(specifier, context),
  });
  const { measure } = await import("./scale/measure.ts");
  process.stdout.write(JSON.stringify(await measure(sizes[0]!)));
} else {
  const columns: Measurement[][] = [];
  for (const size of sizes) {
    console.warn(`Measuring ${size.toLocaleString("en")} tracks…`);
    // A process of its own, so that no size is measured with the memory of another.
    const output = execFileSync(
      process.execPath,
      [
        "--max-old-space-size=16384",
        "--import",
        "reylo/register",
        import.meta.filename,
        "--child",
        String(size),
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    );
    columns.push(JSON.parse(output) as Measurement[]);
  }
  const amount = (value: number, unit: string) => `${value.toFixed(value < 10 ? 1 : 0)} ${unit}`;
  const rows = [
    ["", ...sizes.map((size) => size.toLocaleString("en")), "limit"],
    ...columns[0]!.map(({ name, unit, limit }, row) => [
      name,
      ...columns.map((column) => {
        const { value } = column[row]!;
        return amount(value, unit) + (limit !== undefined && value > limit ? " (over)" : "");
      }),
      limit === undefined ? "" : amount(limit, unit),
    ]),
  ];
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  for (const [name, ...cells] of rows) {
    const padded = cells.map((cell, index) => cell.padStart(widths[index + 1]!));
    console.info([name!.padEnd(widths[0]!), ...padded].join("  "));
  }
}
