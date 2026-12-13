import { dirname } from "node:path";
import { isSea } from "node:sea";

/**
 * The directory of the standalone executable (a Node.js single executable application), which
 * ships the transcoder and the native keyring module next to it. `undefined` when the CLI runs
 * on an installed Node.js, where those come from npm packages.
 */
export const standaloneDirectory: string | undefined = isSea()
  ? dirname(process.execPath)
  : undefined;

/** The keyring module that the standalone archive places next to the executable. */
export const STANDALONE_KEYRING_FILENAME = "streamist-keyring.node";
