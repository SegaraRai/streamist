# Repository guidance

Read [docs/CONCEPT.md](docs/CONCEPT.md) for what Streamist is and is not. Read
[docs/OPERATIONS.md](docs/OPERATIONS.md) before changing Cloudflare resources, GitHub Actions,
secrets, branches, releases, or production data.

## Product boundaries

- Streamist is a self-hosted personal service. Do not add plans, quotas, billing, or other
  multi-tenant SaaS concepts.
- Do not build AI features into the service. Expose capabilities to agents through the CLI, MCP,
  and WebMCP instead, with the same validation and authorization as the UI.
- Released clients must work with any instance. Never bake a hostname into a client build.

## Workflow

- `main` is the only long-lived branch. Every push to `main` deploys the instance.
- Push to `main` only when asked, after `vp run check` and `vp run test` pass.
- Record each user-observable change with `vp exec pnpm change`; do not edit versions by hand.
- Create `v<version>` tags only when asked.
- Never commit or print secrets, credentials, database dumps, or local env files.

## Code

- Use `vp` for dependency management and tasks. Do not add package scripts, ESLint, or Prettier.
- Keep dependency versions in the `pnpm-workspace.yaml` catalog.
- Group files by domain, not by kind; only code shared by several domains goes into shared
  directories.
- Unit tests are sidecar `foo.test.ts` files; tests that cross modules, Workers, Durable Objects,
  HTTP, or child processes go in the package's `tests/`. Rust unit tests live in
  `#[cfg(test)] mod tests`.
- Rust modules with submodules use `foo/mod.rs`, never `foo.rs` beside `foo/`.
- Repository tooling is TypeScript in a workspace package under `tools/`, run directly by Node.js.
- Record a decision in [docs/DECISIONS.md](docs/DECISIONS.md) only when its reason is not
  visible in the code and someone would otherwise revisit it.
