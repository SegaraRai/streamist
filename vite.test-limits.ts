/**
 * Time limits of the tests in every package. The defaults (5 and 10 seconds) are too short for CI
 * runners, which run the packages' tests at the same time on few cores.
 */
export const testLimits = {
  testTimeout: 30_000,
  hookTimeout: 30_000,
};
