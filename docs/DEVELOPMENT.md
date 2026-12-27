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

After changing a dependency, rewrite the license lists that ship with each program
(`vp run @streamist/tool-release#licenses write`); `vp run check` fails while one is out of date.

Run the API and the web app in two terminals. `cf dev` keeps local D1, R2, KV, Queues,
Workflows, and Durable Objects under `apps/api/.cloudflare/state`; put local secrets such as
`BOOTSTRAP_TOKEN` in an ignored `.env` next to `apps/api/cloudflare.config.ts`. The API's task first
applies the D1 migrations that the local database lacks.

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

For UI work without an API, set `$env:STREAMIST_USE_FIXTURES = "true"` before starting the web app.
The fixture library stands in for your account. Preview scenarios reproduce states that otherwise
need an API or other devices, such as another device playing or an agent's consent screen. Open any
page with `?preview=<id>`, for example `/tracks?preview=remote`, or pick one from the library menu at
the bottom of the sidebar. Playback scenarios run the API's own playback hub in the page with
simulated devices, so the device menu and remote controls work. Scenarios live in
`apps/web/src/lib/preview/scenarios.ts`; add one when a change adds such a state.

## Repository

| Path                                  | Contents                                                                     |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| `apps/api`                            | API Worker: HTTP API, `/mcp`, Library Durable Object, jobs                   |
| `apps/web`                            | SvelteKit app for the Web, the PWA, and the native frontend                  |
| `apps/native`                         | Tauri host for Windows and Android                                           |
| `packages/core`                       | Shared domain schemas and rules, with one export per domain                  |
| `packages/client`                     | API requests, the view of the library, and audio in the browser and the apps |
| `packages/player`                     | The player, for pages and the native host alike                              |
| `packages/cli`, `cli-native`          | `@streamist/cli` and its per-platform transcoder packages                    |
| `crates/media`, `transcoder`          | Rust media pipeline and the Container/CLI transcoder                         |
| `crates/{media-sys,tak,tta}`          | Vendored codecs and decoders                                                 |
| `crates/tauri-plugin-...`             | Native playback bridge                                                       |
| `deploy`                              | Instance setup for Cloudflare                                                |
| `tools/{ci,contracts,release,search}` | Repository tooling: fingerprints, structural checks, versioning, search data |
