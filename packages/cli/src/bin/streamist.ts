#!/usr/bin/env node

import { CommanderError } from "@commander-js/extra-typings";
import pc from "picocolors";

import { HttpError } from "../auth/session.ts";
import { createProgram } from "./program.ts";

const program = createProgram();

try {
  await program.parseAsync();
} catch (error) {
  if (error instanceof CommanderError) {
    process.exit(error.exitCode);
  }
  const message =
    error instanceof HttpError
      ? `HTTP ${String(error.status)} ${error.path}: ${error.body.slice(0, 500)}`
      : error instanceof Error
        ? error.message
        : String(error);
  process.stderr.write(pc.red("error ") + message + "\n");
  process.exit(1);
}
