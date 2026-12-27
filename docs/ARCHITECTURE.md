# Architecture

## Components

- **API Worker** (`apps/api`): authentication, upload signing, routing, public API validation,
  and the MCP endpoint. The HTTP API and `/mcp` share one authorization and library layer.
- **D1**: the small account directory, credentials, OAuth grants, user-to-Durable-Object routing,
  and uploads until a week after their import is committed, when only the library knows the files.
- **Library Durable Object**: one SQLite-backed object per account holding library metadata,
  sessions, monotonic sync events, mutations, jobs, artifacts, and tombstones.
- **Playback Durable Object**: one per account and profile, the hub the profile's devices connect
  to. Every open client holds a hibernatable WebSocket there; one connection plays and the others
  control it, and the hub keeps the queue, the position anchored to its clock, and each device's
  name and volume.
- **Query sandbox Durable Object**: one per account and profile. It holds a copy of what that
  profile shows and nothing else, and runs the read-only SQL of `streamist library query` and the
  `query_library` agent tool, so a query cannot reach or slow down the library itself. It deletes itself a day
  after the last query.
- **R2**: source files, generated media, images, migration manifests, and backups.
- **Queues and Workflows**: durable dispatch, retry, reconciliation, retention, and deletion.
  Reconciliation and deletion are explicit, idempotent commands, never implicit cleanup.
- **Transcoder** (`crates/transcoder`): a Rust HTTP server in Cloudflare Containers that runs
  the audio, tag, and image pipeline of `crates/media` in-process. Jobs read and write signed R2
  URLs and never carry media in queue messages. The CLI runs the same binary for local
  transcoding.
- **Web app** (`apps/web`): one SvelteKit application, built for Workers (Web and PWA) and for
  the fetchlet runtime inside the Tauri host. Pages read data through remote functions. The
  client keeps a Dexie metadata cache, an opt-in Cache API media store, and an offline mutation
  queue.
- **Native apps** (`apps/native`): Windows and Android shells with native playback, OS media
  sessions, system-browser OAuth, secure refresh-token storage, and app-private offline media.
  The native build selects `src/platform/native` through the `native` import condition; only
  login, the API proxy, secure storage, media transport, and OS playback differ.
- **CLI** (`packages/cli`): authentication, local files, imports, downloads, and local
  transcoding. Only the CLI touches local paths.

## Routing and authentication

The Web and API Workers share one public origin. Cloudflare routes `/api/*`, `/media/*`,
OAuth, health, `/mcp`, and internal paths directly to the API Worker; every other path reaches
the web Worker, which serves static assets before SvelteKit. The service binding between them
serves SSR and local development, not the public API.

Browsers use an HttpOnly passkey session cookie. The native apps, the CLI, and MCP clients are
fixed first-party public OAuth clients using Authorization Code with PKCE S256 in the system
browser, returning through a loopback listener or, on Android, the app's custom scheme. Other MCP
clients name themselves by the HTTPS URL of a Client ID Metadata Document: the server fetches it
(no redirects, at most 5 KB, never from an IP address or local name), keeps the validated name and
redirect URIs in D1 for as long as its `Cache-Control` says within five minutes and a day, and
then gives the client what its own MCP client may get. The consent page shows the URL's host
beside the claimed name, and says so when the client runs on the computer (loopback redirects only).
The apps and the CLI name the device they run on in `device_name`, which the consent page suggests
as the name of the grant. A request whose client or redirect URI cannot be trusted is not sent back:
the person stays on `/oauth/error`, which takes only fixed codes, host names and the correlation ID
from its address. The CLI and the Windows app end the browser's part on `/oauth/done` once they have
their tokens. There is no dynamic client registration. Codes and tokens are stored as hashes, refresh
tokens rotate on every use, and reuse revokes the grant. Refresh tokens never enter a WebView: the OS
credential store owns them, and access tokens stay in native memory.

Every authenticated route declares what it needs: a scope, or any principal (who it signs in as).
`SCOPE_POLICIES` in `packages/core/src/scopes.ts` lists the scopes and, for each, whether only the
instance owner holds it (`members:read`, `members:write`), whether a token may carry it (all but
`passkeys:write`, `grants:write`, `library:purge` and `history:purge`), and which scopes it brings
along. A browser session holds every scope its account holds; a token holds what the account holder
granted within that. The apps require every scope a token may carry. The CLI and agents may hold
them too: the consent page lists each scope the client asked for, less those the account does not
hold, and the account holder picks which to grant; reads and playback start checked for agents, and
library edits and uploads also for the CLI, while the playback history, the profile, sign-ins and
members start unchecked. In a browser, Settings changes that choice later: the live tokens of the
grant change with it, so it applies at once. An app whose grant lacks a scope that it has come to
require gets it when it renews its tokens. A test fails when an authenticated route declares nothing.

Rate limits protect the instance from a runaway client or a leaked credential. Requests without
an account (sign-in, registration, OAuth, playback connections, MCP without a token) are counted
per address (an IPv6 address by its /48, since one subscriber can hold a whole /48); signed-in
requests per credential, so each browser session, app, CLI and MCP grant counts apart, with media
counted separately because players read it in many Range requests. MCP tool calls count once at
`/mcp`, not again for the API requests they make. Each account also has a daily ceiling counted in
its library, and the playback hub closes a connection that floods it. A refusal is `429` with
`Retry-After` and the code `rate_limited`; the clients wait and retry. A request body has a ceiling
too, 64 KiB without an account and 16 MiB with one, and a larger one is refused with `413`. The
limits live in `apps/api/src/ops/rate-limits.config.ts`.

Count ceilings (`LIMITS` in `@streamist/core/limits`) bound what one account can store where it would
hurt the instance: files per import, images per owner, playlist length, tags, profiles,
remembered devices, sessions and grants, and open invitations. They are the same for every
account. Requests past one fail with the code `limit_exceeded`, and library commands are
rejected with it; sessions, grants and devices instead forget the oldest.

Media URLs are canonical on every platform. Browsers authorize them with the session cookie;
native code attaches a short-lived access token, so credentials never appear in markup or
JavaScript-visible URLs.

A page renders on the server from `/api/bootstrap?view=…`, which names what the page shows. A small
library is answered whole; of a large one, the library Durable Object selects only those entities
from its database (`library-part` in `packages/core`), so neither the Workers' 128 MB nor the
page grows with the library. The app layout seeds `AppState` with the answer, on the server and in
the browser alike, and pages and dialogs read only that state, so both render the same. The state
knows whether it holds all of the library, a part or nothing yet, and shows a list as empty only
when it holds what the list would show. The answer also has what the player shows, for which every
page render asks the playback hub once; client navigation does not. The browser opens the whole
library from its own copy in Dexie and asks for the changes since. It reads everything again when
another release saved that copy or the profile's rules changed, since neither makes a new revision.

Data that belongs to one page, such as the trash, sign-ins or members, stays out of `AppState`: a
remote query of the page (`*.remote.ts`) reads it with the page's credentials, and the page takes
over from what it read. `apps/web/tests/built` renders every page with the built server and fails
if one arrives without its content.

Settings of the device, such as its theme, quality, name and volume, live in localStorage and are
read and changed only through `DeviceSettingsState`. It repeats those that differ from the default
in a cookie, so that the server renders pages with them. The cookie is only a copy: a page reads
localStorage as soon as it runs. The theme itself is applied before the first paint by a small
script in the page's head, which needs no cookie.

Offline, the Web service worker answers every navigation with one stored page, `/offline`. It
gives the library in Dexie to the query the app starts from, and then opens the page that was asked
for; library pages themselves are never cached, so none can show an older library. Edits wait in
the command queue and are applied over the Dexie copy for display only. The shell is stored per
release, and the one before it stays until the new one is complete. Saved media is served only to
pages whose profile may read it, by an allow-list the page sends and the worker stores.

Saving offline goes through one boundary, `OfflineStore`, which each platform implements
(`#platform/offline-store`). The store owns the files, the record of them, the order of downloads
and the space they take; pages only ask and show what it reports. In the browser the record is in
Dexie and the files are in Cache Storage, both per profile. A track is recorded as waiting before
its files are fetched, so that an interrupted download goes on later.

In the native apps the Tauri host owns all of it (`src/offline`): the record is in SQLite
(`offline.db`), the files are beside it in the app's data directory, one folder per account shared
by its profiles, and the host downloads whatever page the window shows. It also keeps each
profile's library, taken from the bootstrap and sync answers it forwards, and reads it whole itself
when it misses some changes. When the server cannot
be reached, the host answers the bootstrap from that copy, so pages render as usual, and marks
every answer of its own with `x-streamist-offline`; the API transport turns a marked answer into
the `TypeError` that a failed `fetch` gives in the browser, so both share the offline logic above.
Signing out removes the account's record, library and files.

Exported files leave through links that carry their own authorization, so a download manager
can open them: single files as signed R2 URLs, and collections as `/api/media/archives/{token}`.
That link lasts 15 minutes and only a hash of its token is stored. Opening it reads the library
again for the profile that made it, and the API Worker streams an uncompressed ZIP straight from
R2. Every stored file's size and CRC-32 are recorded, so each header precedes its data and the
archive's length is known before the first byte; Zip64 records appear only where a classic
field overflows. The library Durable Object only lays out the archive, so a long download never
holds it.

Accounts are created only through single-use registration links (`/register#code=…`); there is
no public sign-up. While the instance has no account, the deployment issues a setup link with
the `BOOTSTRAP_TOKEN` secret, and the account it creates owns the instance. On the Instance page
the owner sees the members and issues, lists and revokes invitation links for further accounts,
optionally fixing their usernames; a new link for a username replaces the earlier one. The code
travels in the URL fragment, so it never reaches server logs or a Referer header, and the bootstrap
token itself never reaches a browser.

## Profiles

Profiles are sparse visibility policies inside the owning Library Durable Object, not accounts
or media namespaces. A request carries its active profile as authorization context, and the
Durable Object projects the snapshot and authorizes media against it. Track rules override
album rules, which override tag rules, which override the profile default; among tag rules an
exclusion wins. Playlists only show visible tracks. Media URLs never contain a profile, so all
profiles share the same cache keys. Profiles are not a security boundary.

## Playback across devices

Playback works like a remote control, not a shared room: every signed-in client connects to the
playback hub of its account and active profile without joining anything, and the hub lists the
connected devices. Each profile plays on its own, so a page never shows or steers what another
profile plays, which may include tracks it hides. The owner's hub keeps the library's name, as
every hub did before they were per profile; a managed profile's hub is named after the library
and the profile, and the library tells each hub when it changes. One
connection plays. Any other one shows what plays and sends commands, which the hub forwards to
the player; only the player reports state. A client that starts playing while no device plays,
or in another tab of the playing device, claims the player role with its state. Moving playback
to another device hands it the queue and the position. Tabs of one browser share a device ID and
appear as one device in each hub they connect to; a device chosen from elsewhere plays in its tab
last in the foreground.
Volume belongs to each device. When the player disconnects, the hub waits 15 seconds for it to
return before it pauses playback.

In the native apps the client is the app's host, not a page: one player per process, for the
account and profile opened last. See [Playback](PLAYBACK.md#in-the-native-apps).

A client opens its WebSocket with a single-use ticket from `POST /api/playback/tickets`. The
handshake cannot carry a bearer token, and a browser would attach its cookie to a handshake from
any site. The ticket names the account and any managed profile, to find the hub that issued it.
The CLI and MCP read and control playback over plain HTTP, as the owner unless a command or tool
call names a profile.

## Invariants

1. A library is modified only through its owning Durable Object.
2. Every accepted mutation receives one strictly increasing library-local revision.
3. Mutations and transform results are idempotent by stable operation key.
4. Job state is derived from terminal item and artifact counts.
5. Object deletion is recorded durably before it happens and retried until reconciled or
   dead-lettered. What a delete command removes stays in the trash, objects included, for
   `TRASH_RETENTION_DAYS` before its objects are queued; until then it can be restored.
6. Upload completion is verified against R2 metadata, never a client callback.
7. Durable Object state, not Workflow history, is the system of record.
8. Cross-entity edits and ingest publication commit in one Durable Object SQLite transaction.
9. Every externally visible operation carries a correlation ID through asynchronous work and
   durable records.
10. Profile selection changes authorization context, never media URLs or cache keys.
11. Stateful resources have explicit physical names and are never deleted by deployment.

## Structural checks

Every page lives in the `(app)` group, which requires authentication, or the `(public)` group.
Pages use remote functions instead of `load` files, and the routes the native platform refuses
are exactly the declared Web-only routes. `vp run check:routes` enforces this, and
`tools/contracts` also enforces the import boundaries between `packages`, `apps/web`, and
`apps/api`. No package depends on Svelte, SvelteKit or Lingui: where a user has to be told
something, a package names it and the web app words it.
