#!/usr/bin/env node

// Checks that a web build is consistent:
//
//   streamist-verify-web-release <build directory>

import { verifyWebRelease } from "../web-release.ts";

const directory = process.argv[2];
if (!directory) {
  throw new Error("Usage: streamist-verify-web-release <build directory>");
}
console.info(`Web release is consistent (${await verifyWebRelease(directory)}).`);
