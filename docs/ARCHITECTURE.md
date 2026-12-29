# Architecture

## Components

- **API Worker** (`apps/api`): authentication, upload signing, routing, public API validation,
  and the MCP endpoint. The HTTP API and `/mcp` share one authorization and library layer.
- **D1**: the account directory, credentials, OAuth grants, user-to-Durable-Object routing,
  and upload records (retained for one week after an import commits, after which only the Library
  Durable Object tracks the files).
- **Library Durable Object**: one SQLite-backed object per account holding library metadata,
  the last change of each entity, mutations, jobs, artifacts, and tombstones.
- **Playback Durable Object**: one per account and profile, acting as the hub for that profile's
  devices. Each open client maintains a hibernatable WebSocket connection; one connection acts as
  the active player while the others control it remotely. The hub stores the playback queue, the
  playback position anchored to its server clock, and each device's name and volume.
- **Query sandbox Durable Object**: one per account and profile. It stores a copy of only the
  data visible to that profile and executes the read-only SQL for `streamist library query` and
  the `query_library` agent tool, isolating queries from the primary Library Durable Object. Before
  each query it copies what changed since the last one, following the library's `entity_changes`. It
  expires and deletes itself one day after the last query.
- **R2**: source files, generated media, images, migration manifests, and backups.
- **Queues and Workflows**: durable dispatch, retry, reconciliation, retention, and deletion.
  Reconciliation and deletion are explicit, idempotent commands, never implicit cleanup.
- **Transcoder** (`crates/transcoder`): a Rust HTTP server in Cloudflare Containers that runs
  the audio, tag, and image pipeline of `crates/media` in-process. Jobs read and write signed R2
  URLs and never carry media in queue messages. The CLI runs the same binary for local
  transcoding.
- **Web app** (`apps/web`): one SvelteKit application, built for Workers (Web and PWA) and for
  the fetchlet runtime inside the Tauri host. Pages read data through remote functions. The
  client keeps the metadata of saved tracks in Dexie, an opt-in Cache API media store, and an
  offline mutation queue.
- **Native apps** (`apps/native`): Windows and Android shells with native playback, OS media
  sessions, system-browser OAuth, secure refresh-token storage, and app-private offline media.
  The web application is built for each platform, which selects `src/platform/native` through the import
  conditions `native`, `windows` and `android`; only login, the API proxy, secure storage, media
  transport, and OS playback differ.
- **CLI** (`packages/cli`): authentication, local files, imports, downloads, and local
  transcoding. Only the CLI accesses local filesystem paths.

## Routing and authentication

The Web and API Workers share one public origin. Cloudflare routes `/api/*`, `/media/*`,
OAuth, health, `/mcp`, and internal paths directly to the API Worker; every other path reaches
the web Worker, which serves static assets before SvelteKit. The service binding between them
serves SSR and local development, not the public API.

Browsers use an HttpOnly passkey session cookie. The native apps, the CLI, and MCP clients are
fixed first-party public OAuth clients using Authorization Code with PKCE S256 in the system
browser, returning through a loopback listener or, on Android, the app's custom scheme.
Third-party MCP clients identify themselves using the HTTPS URL of a Client ID Metadata Document.
The server fetches the document (following no redirects, capping size at 5 KB, and rejecting IP
addresses and local hostnames), caches the validated client name and redirect URIs in D1
according to `Cache-Control` (clamped between 5 minutes and 24 hours), and grants the client the
same scope eligibility as Streamist's own MCP client. The consent page displays the document
URL's host alongside the claimed client name and indicates when the client runs locally (loopback
redirects only). The apps and CLI pass their device name in `device_name`, which the consent page
pre-fills as the grant name. Requests with an untrusted client or redirect URI are never
redirected back; the user remains on `/oauth/error`, which accepts only fixed error codes,
hostnames, and the correlation ID in its query parameters. The CLI and Windows app conclude the
browser flow at `/oauth/done` after obtaining tokens. Dynamic client registration is not
supported. Authorization codes and tokens are stored as hashes, refresh tokens rotate on every
use, and token reuse revokes the grant. Refresh tokens never enter a WebView: they are stored in
the OS credential store, and access tokens remain in native memory.

Every authenticated route declares its required scope, or accepts any authenticated principal.
`SCOPE_POLICIES` in `packages/core/src/scopes.ts` defines all scopes and specifies, for each,
whether it is restricted to the instance owner (`members:read`, `members:write`), whether an
OAuth token may hold it (all except `passkeys:write`, `grants:write`, `policy:write`,
`library:purge`, and `history:purge`), and any implied scopes. A browser session has all scopes
available to its account; an OAuth token has only the subset granted by the user. The native apps
require every token-eligible scope. The CLI and agents may also request them: the consent page
lists each requested scope (excluding any the account lacks), and the user selects which to grant.
For agents, read and playback scopes are checked by default; for the CLI, library edit and upload
scopes are also checked by default; playback history, profile, sign-in, and member scopes start
unchecked. Users can modify a grant's scopes later in browser Settings, which updates its active
tokens immediately. If a native app's grant is missing a newly required scope, it receives that
scope on its next token refresh. A test verifies that every authenticated route declares an
authorization policy.

Rate limits protect the instance from runaway clients and leaked credentials. Unauthenticated
requests (sign-in, registration, OAuth, playback connections, and unauthenticated MCP requests)
are rate-limited per IP address (grouped by `/48` prefix for IPv6, since a single subscriber may
control an entire `/48`). Authenticated requests are rate-limited per credential, so each browser
session, native app, CLI, and MCP grant has an independent bucket; media requests have a separate
bucket because players issue many HTTP Range requests. MCP tool calls are counted once at `/mcp`,
not again for their internal API calls. Each account also has a daily limit tracked in its
Library Durable Object, and the Playback Durable Object closes connections that flood it.
Exceeded limits return HTTP `429` with `Retry-After` and error code `rate_limited`; clients back
off and retry. Request bodies are capped at 64 KiB unauthenticated and 16 MiB authenticated;
larger payloads return HTTP `413`. Limits are defined in `apps/api/src/ops/rate-limits.config.ts`.

Count limits (`LIMITS` in `@streamist/core/limits`) bound per-account storage where unbounded
growth would degrade the instance: files per import, images per owner, playlist length, tags,
profiles, remembered devices, sessions and grants, and open invitations. Limits are identical for
all accounts. Requests exceeding a limit fail with error code `limit_exceeded` and library
commands are rejected; for sessions, grants, and devices, the oldest entries are evicted instead.

Media URLs are canonical on every platform. Browsers authorize them with the session cookie;
native code attaches a short-lived access token, so credentials never appear in markup or
JavaScript-visible URLs.

Pages render on the server using `/api/bootstrap?view=…`, which specifies the data required by
the requested view. The Library Durable Object selects only the entities needed for that view
(`library-part` in `packages/core`), keeping memory usage within the Workers 128 MB limit and
preventing page payloads from growing with library size. The app layout initializes `AppState` with
the bootstrap response on both the server and the browser, and pages and dialogs read exclusively
from `AppState` so SSR and client rendering match. What the response has
is put among the answers that pages ask for, so that nothing is read twice, and an empty state shows
only once an answer tells that there is nothing. The bootstrap response also includes the current player view, fetched once from the
Playback Durable Object during SSR (not during client-side navigation).

After that, pages ask for each view they show, again whenever the library changes. In the native
apps the host answers these requests, online and offline, from its copy of the whole library; it
passes them on to the server as long as the first copy is not complete. Browsers ask the server, and
offline show the tracks they saved. `LibraryState` hides the difference: a `LibraryReader` answers,
either `ServerLibrary` or, in browsers that are offline, `DeviceLibrary`.

What other pages read, such as the trash, the playback history and the settings, is kept the same way
(`OneAnswer` in `loading/one-answer.svelte.ts`), once per account and profile. The server reads it
with the page. Opened in the browser, a page does not wait for it: it shows what was kept, or
placeholders, and reads it again.

Components do not keep track of requests themselves; `src/lib/loading` does it for them. `Turns`
decides which answers still count when requests outrun each other or the library changes, `Loaded`
holds one value that is read, and `Task` runs what the user does, such as saving a form. What there
is of something that is read is a `Load`: nothing yet, a failure, a part, or all of it, perhaps out
of date. Its value can only be taken out after telling these apart, a part has a type of its own,
and `WholeContents` is required wherever something missing would mislead, such as in dialogs that
merge or split. `appearance` decides how each case looks, for `LoadState`, `ListLoading` and
`MenuLoading` alike. Dialogs that edit read the entity again first, so that they do not save over
changes that a list has not shown yet.

Data specific to a single page—such as trash, sign-ins, or members—is excluded from `AppState`.
Instead, a page-level remote query (`*.remote.ts`) fetches it using the page's credentials, and
the page hydrates from that response. `apps/web/tests/built` renders every page against the built
server and fails if any page renders without its expected content.

Per-device settings (such as theme, audio quality, device name, and volume) are stored in
`localStorage` and accessed exclusively through `DeviceSettingsState`. Non-default values are
mirrored to a cookie so the server can apply them during SSR. The cookie is only a mirror; pages
read `localStorage` immediately on load. Theme selection is applied before first paint by a small
inline script in `<head>` without needing a cookie.

When offline, the web service worker responds to all navigations with a single cached page,
`/offline`. That page loads what the browser keeps from Dexie into the initial app query and navigates to
the requested route; library pages themselves are never cached, so that they are not stale. A browser keeps only the
saved tracks with their albums, artists, tags and playlists (`SavedLibrary`), read again once the
library changed, and does not edit offline. In the native apps, edits wait in the command queue: the
page computes what they make of the entities, and the host shows that in place of its own until they
are sent. The app shell is cached per release, and the previous release's cache is retained until the
new cache is complete. Cached media is served only to pages whose active profile is
authorized to read it, enforced via an allow-list that the page sends to the service worker.

Offline media downloads go through a single interface, `OfflineStore`, implemented per platform
(`#platform/offline-store`). The store manages files, metadata records, download ordering, and
disk usage; pages only issue requests and display its reported state. In the browser, metadata is
stored in Dexie and media files in Cache Storage, both partitioned per profile. Tracks are
recorded as pending before their files are fetched so interrupted downloads resume automatically.

In the native apps, the Tauri host manages all offline storage (`src/offline`): metadata is
stored in SQLite (`offline.db`), and media files are stored alongside it in the app data
directory under one per-account folder shared across profiles. Downloads continue regardless of
which page is open.

The host also keeps a copy of the library that each profile sees, in tables that `crates/library`
selects and searches. When a page asks for the revision, the host first reads `/library/changes` step
by step (`offline/sync.rs`) from where its copy is. The owner's copy gets the entities that changed; a
managed profile's gets the IDs of all that it sees whenever that differs, and reads what it lacks.
The server starts a copy anew when it is of another library or when what entities hold changed. For
pages to render while the server is unreachable, the host answers `/api/bootstrap` from its copy with
the last session, and tags what it cannot answer with `x-streamist-offline`. The API transport converts tagged
responses into the same `TypeError` that a failed browser `fetch` throws, so both platforms share
the same offline handling. The host also keeps played music and shown images, including originals,
in two size-limited disk caches (`src/media_store`), since WebViews do not cache what custom
protocols serve across restarts, and on Android not at all. Signing out deletes the account's
offline records, cached library, and media files.

Exported files use self-authorized URLs so external download managers can fetch them: single
files use presigned R2 URLs, and collections use `/api/media/archives/{token}`. Archive links
expire after 15 minutes and only a hash of the token is stored. Opening an archive link re-reads
the library under the creating profile's visibility rules, and the API Worker streams an
uncompressed ZIP directly from R2. Because every stored file's byte size and CRC-32 are already
recorded, each ZIP entry header precedes its data and the total archive length is known before
streaming starts; Zip64 headers are added only when standard ZIP fields overflow. The Library
Durable Object only builds the archive manifest, so long downloads never block it.

Accounts are created exclusively via single-use registration links (`/register#code=…`); there is
no public sign-up. When an instance has no accounts yet, the operator generates a setup link
using the `BOOTSTRAP_TOKEN` secret, and the resulting account becomes the instance owner. On the
Instance page, the owner can view members and create, list, or revoke invitation links for
additional accounts, optionally locking a link to a specific username (creating a new link for
the same username replaces the previous one). Registration codes are passed in the URL fragment
so they never appear in server logs or `Referer` headers, and `BOOTSTRAP_TOKEN` is never exposed
to a browser.

## Profiles

Profiles are sparse visibility policies inside the owning Library Durable Object, not accounts
or media namespaces. A request carries its active profile as authorization context, which the
Durable Object turns into conditions of its queries (`scope.ts`), also those that authorize media. Track rules override
album rules, which override tag rules, which override the profile default; among tag rules an
exclusion wins. Playlists only show visible tracks. Media URLs never contain a profile, so all
profiles share the same cache keys. Profiles are not a security boundary.

## Playback across devices

Playback works like a remote control rather than a shared listening room: every signed-in client
automatically connects to the Playback Durable Object for its account and active profile, and the
hub tracks connected devices. Each profile plays independently, so a client never displays or
controls playback from another profile (which might include tracks hidden from the current
profile). The owner's hub uses the library's ID (matching the pre-profile naming scheme); managed
profile hubs are keyed by both the library ID and the profile ID, and the Library Durable Object
notifies affected hubs on library changes. One connection holds the active player role; all other
connections display its state and send commands through the hub, and only the active player
reports playback state. A client that starts playback while no device is playing—or from another
tab on the currently playing device—claims the player role with its state. Transferring playback
to another device hands off the queue and playback position. Multiple tabs in the same browser
share a device ID and appear as a single device in each hub; if another device transfers playback
to that browser, the most recently focused tab takes playback. Volume is per device. If the
active player disconnects, the hub waits 15 seconds before pausing playback.

In the native apps, the playback client runs in the app's host process rather than a web page:
there is one player per process, bound to the most recently opened account and profile. See
[Playback](PLAYBACK.md#in-the-native-apps).

Clients open WebSockets using a single-use ticket from `POST /api/playback/tickets`. WebSocket
handshakes cannot send a bearer token header, and browsers automatically attach cookies to
cross-origin handshakes. The ticket encodes the account and any managed profile so the Worker can
route to the issuing hub. The CLI and MCP read and control playback over HTTP, acting as the
owner unless a command or tool call specifies a profile.

## Invariants

1. A library is modified only through its owning Durable Object.
2. Every accepted mutation receives one strictly increasing library-local revision.
3. Mutations and transform results are idempotent by stable operation key.
4. Job state is derived from terminal item and artifact counts.
5. Object deletion is recorded durably before execution and retried until reconciled or
   dead-lettered. Deleted items remain in the trash (along with their R2 objects) for
   `TRASH_RETENTION_DAYS` before their objects are queued for deletion, and can be restored until
   then.
6. Upload completion is verified against R2 metadata, never a client callback.
7. Durable Object state, not Workflow history, is the system of record.
8. Cross-entity edits and ingest publication commit in one Durable Object SQLite transaction.
9. Every externally visible operation carries a correlation ID through asynchronous work and
   durable records.
10. Profile selection changes authorization context, never media URLs or cache keys.
11. Stateful resources have explicit physical names and are never deleted by deployment.

## Structural checks

Every page belongs to either the `(app)` route group (which requires authentication) or the
`(public)` group. Pages use remote functions instead of `load` files, and the routes blocked on
the native platform must match the declared web-only routes. `vp run check:routes` enforces these
rules, and `tools/contracts` enforces import boundaries between `packages`, `apps/web`, and
`apps/api`. No package may depend on Svelte, SvelteKit, or Lingui: when a user-facing message is
needed, packages return structured codes or identifiers and `apps/web` renders the localized text.
