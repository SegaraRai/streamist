/**
 * Build output directories excluded from all task cache inputs. Type-aware checks and formatters
 * scan directories across the workspace, so without these exclusions building one package would
 * invalidate cache inputs for every other package's checks.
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
