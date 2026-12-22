/**
 * What builds write anywhere in the workspace, left out of every task's cache inputs. Type-aware
 * checks and formatters list directories across the workspace, so without these a build of one
 * package would count as a change to the inputs of every other package's checks.
 */
export const buildOutputExcludes = [
  "!target/**",
  "!.claude/**",
  "!**/dist/**",
  "!**/dist-standalone/**",
  "!**/.svelte-kit/**",
  "!**/.svelte-kit-native/**",
  "!**/.cloudflare/**",
  "!**/.reylo-dev/**",
  "!**/.wrangler/**",
  "!**/coverage/**",
].map((pattern) => ({
  pattern,
  base: "workspace" as const,
}));
