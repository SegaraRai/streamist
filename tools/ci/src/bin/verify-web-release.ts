#!/usr/bin/env node

// Checks that a web build or deployment is consistent:
//
//   streamist-verify-web-release <build directory or https:// URL>

import { verifyWebRelease } from "../web-release.ts";

const target = process.argv[2];
if (!target) {
  throw new Error("Usage: streamist-verify-web-release <build directory or https:// URL>");
}
console.info(`Web release is consistent (${await verifyWebRelease(target)}).`);
