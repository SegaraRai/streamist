#!/usr/bin/env node

// Checks the route contracts of the web application in the working directory.

import { verifyRouteContracts } from "../routes.ts";

const result = verifyRouteContracts();
console.info(
  `Verified route contracts: ${String(result.shared)} shared, ${String(result.webOnly)} Web-only.`,
);
