# Repository guidance

**Self-hosting?** If this checkout's `origin` is not `SegaraRai/streamist`, it is probably a
fork that someone uses to run their own instance. Then you are most likely here to deploy or
update it, not to develop Streamist: follow [deploy/README.md](deploy/README.md). A fork stays
current by syncing with upstream; each sync deploys the new revision and applies its migrations,
so do not change source files to update or configure an instance.

The rest of this file is for developing Streamist itself.

Read [docs/CONCEPT.md](docs/CONCEPT.md) for what Streamist is and is not. Read
[docs/OPERATIONS.md](docs/OPERATIONS.md) before changing Cloudflare resources, GitHub Actions,
secrets, branches, releases, or production data.

## Product boundaries

- Streamist is a self-hosted personal service. Do not add plans, quotas, billing, or other
  multi-tenant SaaS concepts.
- Do not build AI features into the service. Expose capabilities to agents through the CLI, MCP,
  and WebMCP instead, with the same validation and authorization as the UI.
- Released clients must work with any instance. Never bake a hostname into a client build.
- While the version is 0.x, do not add code to keep apps, the CLI and servers of different versions
  working together: the quality of the code comes first. Data that is already stored still has to be
  migrated.

## Workflow

- Develop on `main`. Every push to `main` deploys the upstream instance.
- `stable` is the latest release, which forks deploy, and the default branch on GitHub. Only
  publishing a release moves it, by fast-forward: never commit to it. Start branches from `main` and
  open pull requests with `--base main`, since tools otherwise pick `stable`.
- After editing, run `vp run fix`: it formats TypeScript, Svelte and Rust, sorts and fixes styles,
  and refreshes the message catalogs and generated Rust code for SQL queries.
- While working, run `vp run check:fast`: formatting, change intents, routes, catalogs and the
  TypeScript packages' types, in seconds. Before committing, also run the lints and tests of the
  packages the change can affect, such as `vp run @streamist/api#lint` and
  `vp run @streamist/api#test`, or `vp run check` and `vp run test` when it reaches across packages.
  `vp run` takes one task: anything after it is passed to that task as arguments.
- Push to `main` only when asked. CI runs the full checks and tests before it deploys, so a push
  needs no full local run; if CI fails, fix it and push again.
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
- Rust modules with submodules use `foo/mod.rs`, never `foo.rs` beside `foo/`. Keep `mod.rs`
  slim: module declarations, re-exports, and the few types or helpers its submodules share; put
  the rest in named submodules.
- Write the product name as "Streamist" wherever people read it (UI, prose, display names such
  as the MCP server title, release file names); keep "streamist" for identifiers (packages,
  crates, the CLI command, OAuth clients, headers, environment variables).
- `guides/` holds help and recommendations for users and their agents, which every instance serves:
  a `summary` in the front matter, then a heading. A new file needs no code. Use fictional names in
  examples. `apps/api/src/library/guides.ts` injects generated sections such as the SQL schema and
  rewrites links under `https://streamist.example.com/` to the instance's origin.
- Native app SQL queries live in `queries/*.sql` under `crates/library` and the host's `offline`
  module, from which `tools/rusqlite` generates `queries.rs`. Specify a type that Reylo cannot
  infer (or a narrower type) in a comment: `-- @type count u32`, or `-- @type :open bool` for a
  parameter.
- Repository tooling is TypeScript in a workspace package under `tools/`, run directly by Node.js.
- Record a decision in [docs/DECISIONS.md](docs/DECISIONS.md) only when its reason is not
  visible in the code and someone would otherwise revisit it.

## UI writing

- Use one word for one thing across the UI. In Japanese:
  - 取り込み for an import, not インポート.
  - 曲 where people listen to or count tracks, and トラック where they manage the library.
  - 中止 for stopping work in progress, キャンセル for dismissing a dialog, and 取り消す for revoking.
- In Japanese, end loanwords from English -er, -or and -ar with a long vowel mark: フォルダー,
  ブラウザー, ビューアー. ライブラリ stays without one.
- In Japanese, put no space between Japanese and Latin text or placeholders within a sentence. Keep it
  between a label and its value, as in 作成 {0}. Use the full-width colon (：).
