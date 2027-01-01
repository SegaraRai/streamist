# Decisions

Design decisions whose rationale is not obvious from the code. Revisit a decision when its stated
condition changes, not simply because an alternative becomes popular.

## Media

- **No media subprocesses.** The transcoder links every codec statically (Git submodules pinned
  to release tags under `crates/media-sys/vendor`) and runs no FFmpeg, libvips, or other child
  process. Uploads are untrusted: the pipeline checks dimensions before decoding, caps images at
  32,768 px per side, 100 megapixels, and 512 MiB of decoder memory, builds libheif without
  plugin loading, and fails corrupt input instead of producing partial output.
- **Opus only, at 96 and 192 kbps VBR.** 96 kbps is the conservative data-saver point
  (RFC 6716 puts full-band stereo music at 64–128 kbps). 192 kbps adds headroom for difficult
  material at almost no encoding cost; 256 kbps was rejected because it is 57% larger than 160
  while 192 is already above that range.
  AAC remains an accepted input but is never generated: every supported browser plays WebM Opus.
- **Deterministic WebM.** The muxer writes no source metadata, timestamps, or random UIDs, and
  uses DiscardPadding so players output exactly the source samples. Identical inputs produce
  identical bytes.
- **Images are resampled in linear light** (Lanczos3, 16-bit, premultiplied alpha). Averaging
  gamma-encoded values darkens thin bright lines such as white text on dark covers. Output is
  8-bit sRGB AVIF; HDR is converted to SDR because artwork is consumed by browsers.
- **Artwork palettes** are 12 OKLab clusters with pixel centroids, stored with a versioned
  algorithm name (`oklab-kmeans-v1`) so that changing the algorithm never makes results
  ambiguous. Every image has a palette; a fully transparent one gets a single neutral swatch.
- **Loudness is measured, never applied to the audio.** The transcoder records BS.1770
  measurements and players apply gain, so normalization on/off, track or album mode, and the
  target level stay player settings that need no re-encode. The Opus header's output gain stays
  zero because every decoder must apply it. Each track stores its 0.1 LU gating-block histogram
  so an album (whose track membership is editable) can be gated as a single program; averaging
  track loudness values would ignore the relative gate.
  Every track has a loudness analysis because tracks are only created from transcoded sources;
  libraries imported from elsewhere must be transcoded rather than importing tracks without
  analyses.
- **Gapless playback in browsers appends to one media source rather than decoding in the page.**
  WebCodecs with an AudioWorklet would be exact too, but the page would take over buffering, and
  audio outside a media element is suspended in the background on phones. Browsers account for the
  Opus pre-skip on the timeline but drop it only once, so each subsequent track is offset earlier
  by one pre-skip and trimmed via the append window; without this adjustment, 6.5 ms is dropped or
  duplicated at every transition.
  Tracks are fetched in full because files are small and seeking backward should not trigger
  another network request.
- **Local transcoding never falls back to the cloud.** A source committed with
  `transcode: "local"` is claimed and encoded by the importing machine with the same binary and
  the same result checks. It exists so large imports can avoid Containers entirely.
  The Windows app runs the same binary in a separate process because uploads are untrusted, and
  retains the original files uploaded by the page so local transcoding requires no download.
- **Container shape.** One vCPU, 3 GiB, and 6 GB disk is the smallest shape Cloudflare will
  schedule for the worst inputs (a 100-megapixel image uses about 1.5 GiB; a 2 GiB WAV needs
  about 2.6 GB of disk). Audio is limited to four hours per job so it fits the 900-second
  timeout; longer sources belong to local transcoding.
- **Instances copy a prebuilt transcoder image.** Upstream publishes the image to Docker Hub,
  tagged with the content hash of the transcoder sources. Durable Object-managed Containers can
  only start from the account's own Cloudflare registry, so deployment copies the image there
  once per hash via the registry HTTP API rather than Docker. Deployments whose transcoder
  sources match a published hash require no Docker or Rust build; forks that modify the
  transcoder build and push their own image.
- **Several Containers per account, one job each.** Cloudflare does not enforce an instance limit
  for Durable Object-managed Containers, so `CONTAINERS_PER_ACCOUNT` caps concurrency per
  account. Accounts never share Containers because uploads are untrusted and each job receives
  presigned URLs to its account's files. When all Containers for an account are busy, workflows
  sleep and retry rather than failing, since a single import can enqueue thousands of files.

## Self-hosting

- **Forks opt in to every workflow.** Upstream's distribution jobs (client builds, image
  publishing, versioning, releases) would fail or publish in a fork, so they run only where
  `STREAMIST_DISTRIBUTION=true`, and deployment only where `STREAMIST_DEPLOY=true`. A repository
  variable is used instead of comparing `github.repository`, so a fork can opt in without editing
  files that would conflict when it syncs.
- **Publishing a release moves `stable` with the maintainer's credentials, not from a workflow.**
  GitHub rejects pushes made with a workflow's `GITHUB_TOKEN` when the push includes workflow
  file changes, so pushing `stable` from CI would fail whenever `main` modified a workflow since
  the previous release. `GITHUB_TOKEN` cannot be granted the `workflows` permission, and storing
  a personal access token would add another secret to manage.
- **Ceilings and rate limits protect the instance; they are not quotas.** Streamist has no plans,
  so every limit is one fixed value for all accounts, chosen far above personal use and kept in
  one place (`LIMITS`, `rate-limits.config.ts`). They bound what makes the instance slow or
  expensive: per-library metadata volume (images, playlists, tags), Durable Object storage, and
  request volume.
  Do not turn them into per-user settings; raise the global constant instead if legitimate usage
  reaches a limit.
- **Registration only through single-use links.** The setup link avoids entering
  `BOOTSTRAP_TOKEN` in a browser: that token also authorizes internal deployment endpoints and
  must remain restricted to the operator.
- **A backup is restored into a new Durable Object, and the account is then pointed at it.** The
  active library remains intact while the restored Durable Object is verified—and remains
  available for rollback afterward—avoiding maintenance mode. Background jobs for the inactive
  library are paused so they do not delete media still referenced by the other library. Restore
  is an operator-only workflow with dedicated endpoints and a token that is only enabled when
  configured for deployment, with no CLI command, MCP tool, or UI page.

## Caching

- **No endpoint returns or caches a full library.** A 16,000-track library exceeds the Workers RPC
  payload limit, and a 100,000-track library exceeds isolate memory. Pages fetch only the data they
  display, and replicas sync from `entity_changes`, which records only each entity's latest change
  rather than full change history—making initial sync, catch-up sync, and incremental sync the same
  operation.
- **Media bytes are never stored in KV.** The Worker reads them from R2, including
  byte ranges, and serves them from the app's origin; presigned R2 URLs are only for downloads and
  transcoding. Cache Storage is the only offline media
  cache in the browser.

## Library model

- **Each type of entity has its own table, and `records` tracks every ID.** Foreign keys link
  live entities so deleted rows are removed from their entity tables immediately, while their row
  in `records` remains to prevent ID reuse and the trash stores the JSON payload needed for
  restoration. Extensible enum columns (such as kinds and roles) omit SQL `CHECK` constraints
  because Durable Object SQLite cannot alter constraints in place, and rebuilding a referenced
  table can silently cascade-delete child rows. Each library belongs to a single account, stored
  once in `library_state`.
- **Playlist order uses private Fraci keys** stored as SQLite BLOBs, so a move writes one row.
  Entities expose ordered ID arrays, so clients never depend on the key encoding.
- **Playlists order entries, not tracks.** A track may appear more than once, so each
  appearance has its own entry ID, and removing or moving one leaves the other appearances in
  place.
- **Credits are the only artist reference.** An album or track is filed under its first
  `primary` credit; there is no separate primary-artist field to drift from the credits. Roles
  use a fixed vocabulary that clients can group and localize, while `roleLabel` preserves
  release-specific wording (such as `"Strings arrangement"`) without expanding the enum. Each
  join string belongs to the credit it precedes, so reordering or removing credits keeps joins
  attached to the right credit.
- **Parentheses in an artist name stay in `creditedAs`.** "Character (CV. Actor)" credits the
  character as `primary` with the whole text as `creditedAs`, and the actor as `vocalist`, a role
  that counts as performing but is not named in the artist line. Join strings only precede a
  credit, so they cannot hold the closing parenthesis, and parentheses also name affiliations,
  members and aliases, so an import cannot tell from the text who sings.
- **Splitting an artist targets only selected `creditedAs` values and moves aliases rather than
  copying them.** `artist.split` only modifies credits matching the specified `creditedAs` values,
  since a different spelling may represent different contributors. The names and aliases that were
  split move to the replacement part credited by one of them, so future imports resolve to that
  artist; copying them across multiple artists would create ambiguous aliases on import.
- **Images belong to exactly one owner and have no order.** Album, artist, and playlist images
  carry at most one display role each (`artwork`, `heroBackground`). There is no shared image
  set; add one only if cross-owner sharing becomes a requirement.
- **A stored file is retained as long as any entity references it, regardless of how it was
  imported.** Tracks reference audio files, images reference picture files, audio files reference
  their CUE sheets, and albums reference their attachments. CUE sheets are not stored as album
  attachments because tracks split from a CUE sheet can be moved to another album.
- **Attachments belong to a single album independently of their original import.** Files such as
  rip logs or booklets describe the release, so they persist as long as the album exists even if
  the originally imported tracks are deleted. Lyrics files are also stored as attachments: their
  text is copied into track metadata, after which the track lyrics can be edited independently.
  Attachments are stored verbatim without transcoding and create no transcoding jobs. Image scans
  are stored as album images instead so they are rendered into image variants.
- **Embedded pictures are extracted as standalone source files.** Each picture embedded in an
  audio file is extracted verbatim and stored as its own derived source file, allowing it to be
  downloaded or re-rendered without the audio file; duplicate embedded pictures across files or
  folders in an import are deduplicated into a single image. Because job commands are planned
  before reading the file, each audio file is allocated slots for up to `LIMITS.embeddedPictures`
  (48) pictures (fewer if CUE sheet tracks consume part of the 512-output transcoder request
  limit, with excess pictures reported). Only the slot count is reserved upfront: output IDs and
  R2 object keys are derived deterministically from the job item, and database records are
  written only for pictures actually present, avoiding unused output rows that would push a
  100,000-track library toward the 10 GB Durable Object storage limit.
- **Albums store the release date; a track stores one only when it differs** (for example, on
  compilations). Storing the date on every track would require updating every track to fix an
  album's year and leave no single album date when tracks disagree. Date precision is inferred
  from the stored string (`2001`, `2001-02`); there is no separate display-text field because the
  original tag wording is preserved in the source file's tags.
- **Tags are entities, separate from file genres.** A track's effective tags are its own plus its
  album's. An exclusion wins over an inclusion so that "exclude R18" hides a track that
  "include vocals" also matches.
- **Search matches by script and reading, not UI locale.** Queries are ranked in order: exact
  text match, punctuation- and space-insensitive match, unordered word match, and phonetic or
  reading match. Only reading matching is language-specific, implemented as per-language modules
  under `packages/core/src/search/` (such as `ja/`) that determine whether the query can
  represent a reading. Matching is driven by the characters in the query rather than the UI
  language, because libraries commonly contain multiple languages.
- **Japanese search tries every reading of a kanji instead of guessing one.** Morphological
  analyzers pick a single reading, which works well for titles but frequently misreads personal
  names (such as 陽菜 or 結衣), and require ~18 MB dictionaries. A per-kanji reading table is
  ~50 KB compressed and requires no extra per-library storage, at the cost of broader matches on
  short queries. `word-readings.json` is limited to common words to avoid maintaining a full
  dictionary; rare names and title-specific readings belong in sort names, which search indexes
  regardless of language.
- **Search normalizes kanji variants to a single canonical form**, such as 髙/高 and 櫻/桜,
  because release tags vary and not all keyboards can input every variant. Each variant maps to
  one common kanji; merging every pair transitively from the source data would falsely conflate
  distinct characters such as 堺 and 界.
- **Edits that select tracks by query do not use fuzzy search.** False positives in search
  results can be ignored by the user, whereas an edit modifies them. Therefore `tracksToEdit`
  matches titles and artist names using exact case- and width-insensitive comparison (like tag
  names), regardless of how lenient search becomes. To edit search results, pass the resulting
  track IDs explicitly.
- **Irreversible changes use dedicated preview tools instead of a dry-run flag.** Merges and bulk
  track edits bypass the trash. Agents preview them using a separate read-only tool: a dry-run
  flag on a mutating tool would still require write scopes and confirmation. Previews are
  computed directly from the exact write set the operation would apply (including artists left
  without credits), so the preview and execution cannot diverge. Merges require a preview token
  proving the preview was inspected; bulk track edits only require the preview's library
  revision, since they are often small.

## Native apps and authentication

- **A small fixed-profile OAuth server instead of Better Auth.** Streamist has a few fixed
  first-party public clients and a fixed set of scopes. Revisit if third-party clients, OIDC
  federation, or delegated scope administration become requirements.
- **The Android app returns from sign-in through its custom scheme, not an App Link.** An App
  Link needs its host in the app's manifest when the app is built, so a released app could verify
  only one instance, while any self-hosted instance must work with it. The scheme is safe with
  PKCE, and the debug build uses a scheme of its own. Revisit if Android offers verified links for
  hosts chosen after install.
- **No token carries `passkeys:write`.** Only a browser session can add, rename, or remove a
  passkey; tokens with `signins:read` can only list their names. Because passkeys authenticate
  the account, allowing a leaked app, CLI, or agent token to register a passkey would let an
  attacker retain access after the token is revoked. Managing sessions and connected apps
  (`signins:write`) is permitted for tokens (including agents), because revoking credentials
  never escalates access and allows agents to clean up their own grants.
- **Only a browser session can modify a connected app's scopes (`grants:write`).** If
  `signins:write` allowed scope edits, a token could escalate its own or another agent's
  permissions. Users can grant more scopes than a client initially requested, because an agent is
  unaware of scopes added after sign-in and tools requiring ungranted scopes are hidden from its
  tool list.
- **Only a browser session can write the library policy (`policy:write`).** Agents follow its text
  in every subsequent session, so an agent misled by untrusted file-tag text could otherwise inject
  persistent instructions for future sessions. Agents suggest wording and the user applies it. The
  recommendations in `guides/` are separate files bundled with each release, so each account's
  policy stores only owner-specific overrides rather than becoming an outdated copy of the built-in
  guides.
- **Deletions go to a trash instead of behind a `library:delete` scope.** A separate delete scope
  would not distinguish an agent's mistake from an intentional deletion, and merges are just as
  destructive; the critical requirement is preventing loss of original files. Every delete
  command therefore moves removed entities and their files to the trash for 30 days, where
  `library:write` can restore them. Only early purging is permanent, and no token can hold
  `library:purge` (for the same reason as `passkeys:write`), ensuring a leaked token or errant
  agent can only perform recoverable deletions. Trash entries store snapshots of deleted records
  rather than soft-delete flags on live tables, so library readers do not need to filter trashed
  rows and restores sync as normal upserts. Merges and automated cleanup remain immediate.
- **Playback history has its own scopes.** Playback history is more sensitive than library
  metadata, so `library:read` excludes it and previously authorized agents do not gain access
  automatically. Because arbitrary SQL queries cannot be reliably restricted per table before
  execution, callers with `history:read` query a separate sandbox copy rather than sharing a
  database containing restricted rows. No token can hold `history:purge` (for the same reason as
  `library:purge`): history has no trash and is permanently erased when purged.
- **Trash originals download through the Worker, not presigned R2 URLs.** Trash archive links
  verify on every request that the files are still in the trash, so purging a trash entry
  invalidates its download links immediately; presigned R2 URLs would outlive a purge or force
  the purge to wait for expiration.
- **The instance owner may let the CLI or an agent invite members (`members:write`).** Accounts
  created via an invitation link outlive the token that created the link, but they are isolated
  accounts with no access to the owner's library, so the owner chooses whether to grant
  `members:write` on the consent page (unchecked by default). Scopes have no per-client ceiling
  because both humans and agents use the CLI. Member removal is deferred to full account
  deletion, which must also delete the member's library.
- **Agents choose a profile per call; no token is bound to one.** The CLI and MCP tools default
  to the owner profile unless a call specifies a profile. Because profiles are visibility
  policies rather than security boundaries, any account token can access all profiles; binding a
  token to a profile would imply a security boundary that does not exist. Revisit this if
  profiles become a security boundary. WebMCP tools automatically use the active profile of the
  page (encoded in the path for native pages).
- **A device-bound session keeps no long-lived fallback cookie.** Chrome's DBSC guide suggests
  keeping a fallback cookie for renewal failures, but a copyable fallback would reintroduce the
  long-lived bearer credential that DBSC is meant to eliminate, and browser sessions are the sole
  credential allowed to manage passkeys. If a browser's DBSC key stops working, the user signs in
  again. Binding is only offered at sign-in, so pre-existing sessions remain unbound until they
  expire.
- **DPoP binds refresh tokens, not access tokens.** The Windows and Android apps prove possession
  of a non-exportable key kept in the platform keystore at `/oauth/token`, binding their refresh
  tokens to it so a token copied from the credential store cannot be renewed elsewhere. On a new
  sign-in, the app discovers the server's `dpop_signing_alg_values_supported` and picks the first
  supported algorithm in `ML-DSA-65` → `ML-DSA-87` → `ML-DSA-44` → `ES384` → `ES512` → `ES256`
  order, trying hardware-backed storage before the OS non-exportable software keystore; each
  account keeps its own key across restarts without re-selecting until the next sign-in. Access
  tokens stay bearer tokens: they expire after ten minutes and never leave the apps' Rust host, so
  a proof with every request would add little. Asking for one with media alone would add nothing,
  since a stolen token would still open the API. `jti` values are not stored because every token
  request also needs a single-use authorization code or refresh token. A software keystore
  key still provides binding: it cannot be exported as a file and can only be used by processes
  on that device. The CLI holds no keystore key and sends no proof, so its sign-ins stay unbound.
- **A bound refresh token can be sent again until its replacement is used.** The answer to a renewal
  can be lost after the server has rotated the token, for example when a phone goes to sleep, and
  treating the next attempt as reuse signed the device out. There is no time limit, since the next
  attempt may come hours later. This gives up little: renewing needs the device's key, and reuse of
  a token whose replacement was used still revokes the sign-in. A captured request could be replayed
  for the five minutes its proof is valid, which yields no lasting access because the stolen tokens
  cannot be renewed without the key. Unbound sign-ins (the CLI and MCP clients) get no such retry,
  because a copied token would look the same.
- **Platform credential stores instead of Stronghold.** Only a refresh token is stored, and the
  OS stores are a stronger boundary than a second vault with its own key bootstrap.
- **The CLI signs in over SSH with a copy-paste code, not the device flow.** Because the browser
  cannot redirect to a loopback address on a remote host, the instance displays the authorization
  code on-page for the user to paste. This reuses the existing consent page, single-use code, and
  PKCE flow. The OAuth device flow would require additional endpoints, polling, and server-side
  state, and is more susceptible to phishing: a victim only needs to approve an
  attacker-initiated request, whereas copy-paste requires explicitly handing over the code.
- **On Linux without a Secret Service, the CLI stores credentials in a plain file.** The Linux
  kernel keyring (the keyring library's fallback) drops credentials when an SSH session ends,
  after a reboot, or after three idle days, and may be unavailable in containers. Encrypting the
  file would still require storing a key alongside it. If a Secret Service is present but locked,
  the CLI returns an error rather than silently downgrading to plaintext storage.
- **Client ID Metadata Documents, not dynamic client registration, for third-party MCP clients.**
  Metadata clients store no server-side state until a user signs in, whereas open registration
  would let anyone fill D1 with client records. MCP clients attempt metadata documents before
  falling back to registration. A metadata client receives the same scope eligibility as
  Streamist's own MCP client, since the document's name is self-asserted; the consent page
  displays the document's host as the verified identity. Documents are cached in D1 rather than
  the Cache API because Cache API entries are per-datacenter and token renewals would repeatedly
  refetch them. Revisit if a required MCP client only supports dynamic registration.
- **Browsers cache only saved tracks and their related metadata, and do not support offline
  editing.** Mobile browsers cannot reliably store or sync a 100,000-track library, and offline
  edits require uncached library data (such as other albums to move a track into). Use the native
  apps for full offline library access. Revisit if in-browser SQLite becomes practical for its
  bundle size.
- **Links prefetch page data without pre-rendering.** SvelteKit's `forkPreloads` renders the target
  page in a Svelte fork where effects do not run. Because data fetching is triggered by effects,
  links would still need to prefetch data separately. With SvelteKit 3.5 and Svelte 5.62 it also
  broke navigation, throwing inside Svelte (`reconcile`) and leaving the previous page mounted.
  Revisit when `forkPreloads` is no longer experimental.
- **The native host stores downloaded media and a library cache in SQLite; pending offline edits
  stay in Dexie.** The host must render pages and run downloads offline regardless of which page
  is open, which WebView storage cannot support. Pending edits are validated, applied
  optimistically, and flushed by code shared with the web app, which passes the resulting
  optimistic entities to the host for list and search queries, avoiding a duplicate edit
  implementation in Rust. Revisit if offline edits must
  flush while no page is open or be visible in Android Auto.
- **Reylo type-checks the native app SQL, while a custom generator emits the Rust bindings.**
  Reylo's generated Rust code requires `sqlx`, which is async, whereas the host executes short
  synchronous transactions; `sqlx` 0.9 also cannot be linked alongside `rusqlite` 0.44, which would
  force an all-at-once migration. Only search builds SQL dynamically in Rust, since its predicates
  depend on the query terms. Revisit when Reylo supports `rusqlite`.
- **Platform-native playback** (Media3 on Android, Windows MediaPlayer) behind thin bridges, not
  a cross-platform audio wrapper that would hide the APIs OS integration needs.
- **The Windows title bar is drawn by the pages, with native overlay windows over its buttons.**
  WebView2 supports system-drawn window controls via Window Controls Overlay, which would replace
  both, but only in prerelease SDKs that `wry` cannot use. Tauri's overlay title bar is
  macOS-only. Existing plugins for Windows snap layouts use the same overlay-window approach with
  extra unnecessary code. Revisit when Window Controls Overlay ships in a stable WebView2 SDK.
- **Playback devices connect through a Durable Object over hibernatable WebSockets, not WebRTC.**
  Discovery and signaling would require a central hub anyway. Idle hibernated WebSocket
  connections are billed only on connect and on incoming messages (at a 20:1 ratio); outgoing
  messages and automatic ping responses are free. Separating the hub into its own Durable Object
  ensures waking it never triggers Library Durable Object migrations or cache loads. Revisit if
  audio itself is streamed directly between devices.
- **The apps update only on explicit user action, and the Windows installer is not
  Authenticode-signed.** A dedicated signing key signs the Windows installer and the updater
  verifies that signature before running it, so requiring a code-signing certificate (which
  individual developers in many countries cannot obtain) would not improve update security.
  Android enforces that updates are signed with the same key as the installed APK. Apps never
  auto-update silently, as that would interrupt playback or put a client ahead of an un-updated
  server. Bad releases are fixed forward with a new release rather than rolled back.
