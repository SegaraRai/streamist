# Development

Requires Node.js (the version in `package.json`), Rust (`rust-toolchain.toml`), Vite+ (`vp`), and
Docker for the transcoder Container. The C codec sources are Git submodules: clone with
`--recurse-submodules --shallow-submodules`, or run `git submodule update --init --depth 1`.
Package scripts, ESLint, and Prettier are intentionally not used.

```sh
vp install
vp run check
vp run test
```

After changing dependencies, regenerate the bundled license lists
(`vp run @streamist/tool-release#licenses write`); `vp run check` fails if any list is out of date.

Run the API and web app in two terminals. `cf dev` stores local D1, R2, KV, Queues, Workflows,
and Durable Objects under `apps/api/.cloudflare/state`; place local secrets such as
`BOOTSTRAP_TOKEN` in a gitignored `.env` file next to `apps/api/cloudflare.config.ts`. The API
dev task automatically applies any pending D1 migrations to the local database before starting.

```sh
vp run @streamist/api#dev
```

```sh
vp run @streamist/web#dev
```

Containers cannot run on Windows, so the API starts without them there: start it in WSL to transcode
locally.

To create the first local account, issue a setup link and open it:

```powershell
curl.exe -X POST -H "Authorization: Bearer <BOOTSTRAP_TOKEN>" http://localhost:8717/internal/setup-link
```

For UI work without running the API, set `$env:STREAMIST_USE_FIXTURES = "true"` before starting
the web app to use the fixture library instead of a real account. Preview scenarios simulate states
that otherwise require an API or multiple devices, such as remote playback or an agent consent
screen. Open any page with `?preview=<id>` (for example, `/tracks?preview=remote`) or select a
scenario from the library menu at the bottom of the sidebar. Playback scenarios run the API's
playback hub in-page with simulated devices so the device menu and remote controls work. Scenarios
are defined in `apps/web/src/lib/preview/scenarios.ts`; add a scenario whenever a change introduces
a new UI state of this kind.

## Large libraries

`vp run @streamist/api#scale 10000 100000` populates synthetic libraries of those sizes and
benchmarks library-wide operations against Cloudflare's limits. [SCALE.md](SCALE.md) describes how
Streamist was scaled to support 100,000-track libraries.

## Repository

| Path                                  | Contents                                                                     |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| `apps/api`                            | API Worker: HTTP API, `/mcp`, Library Durable Object, jobs                   |
| `apps/web`                            | SvelteKit app for the Web, the PWA, and the native frontend                  |
| `apps/native`                         | Tauri host for Windows and Android                                           |
| `packages/core`                       | Shared domain schemas and rules, with one export per domain                  |
| `packages/client`                     | API client, library state, and browser/app audio playback                    |
| `packages/player`                     | Core player shared by web pages and the native host                          |
| `packages/cli`, `cli-native`          | `@streamist/cli` and its per-platform transcoder packages                    |
| `crates/media`, `transcoder`          | Rust media pipeline and the Container/CLI transcoder                         |
| `crates/{media-sys,tak,tta}`          | Vendored codecs and decoders                                                 |
| `crates/tauri-plugin-...`             | Native playback bridge                                                       |
| `deploy`                              | Instance setup for Cloudflare                                                |
| `tools/{ci,contracts,release,search}` | Repository tooling: fingerprints, structural checks, versioning, search data |
