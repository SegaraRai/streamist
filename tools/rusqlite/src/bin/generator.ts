// Run by `reylo generate`, which sends what it found out about the queries.
import { writeFileSync } from "node:fs";

import { defineGenerator } from "reylo/generator";

import { rustFile } from "../rust.ts";

const output = process.argv[2]!;

await defineGenerator((request) => {
  writeFileSync(output, rustFile(request.queries));
  return {
    files: [output],
  };
});
