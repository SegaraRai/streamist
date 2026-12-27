# Decisions

Choices whose reasons are not visible in the code. Revisit one when its stated condition
changes, not because an alternative became popular.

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
  zero because every decoder must apply it. Tracks keep their 0.1 LU histogram of gating blocks
  so an album, whose membership is editable, is gated as one programme; averaging track
  loudness would ignore the relative gate.
  Every track has an analysis, because tracks are only created from transcoded sources; a
  library imported from elsewhere must be transcoded again rather than bring tracks without
  one.
- **Gapless playback in browsers appends to one media source rather than decoding in the page.**
  WebCodecs with an AudioWorklet would be exact too, but the page would take over buffering, and
  audio outside a media element is suspended in the background on phones. Browsers count the
  Opus pre-skip on the timeline yet drop it only once, so each following track starts a pre-skip
  early and the append window cuts it off; without that, 6.5 ms are lost or doubled at every join.
  A track is fetched whole, as its file is small and a jump back must not fetch it again.
- **Local transcoding never falls back to the cloud.** A source committed with
  `transcode: "local"` is claimed and encoded by the importing machine with the same binary and
  the same result checks. It exists so large imports can avoid Containers entirely.
  The Windows app runs the same binary as a separate process, since uploads are untrusted, and
  keeps the originals the page uploads, so that converting them downloads nothing.
- **Container shape.** One vCPU, 3 GiB, and 6 GB disk is the smallest shape Cloudflare will
  schedule for the worst inputs (a 100-megapixel image uses about 1.5 GiB; a 2 GiB WAV needs
  about 2.6 GB of disk). Audio is limited to four hours per job so it fits the 900-second
  timeout; longer sources belong to local transcoding.
- **Instances copy a prebuilt transcoder image.** Upstream publishes the image to Docker Hub,
  tagged with the content hash of the transcoder sources. Containers that a Durable Object manages
  start only from the account's own Cloudflare registry, so a deployment copies the image there
  once per hash, over the registry HTTP API instead of with Docker. A deployment whose sources hash
  to a published tag therefore needs no Docker or Rust build; a fork that changes the transcoder
  builds its own.
- **Several Containers per account, one job each.** Cloudflare sets no instance limit for Containers
  that a Durable Object manages, so `CONTAINERS_PER_ACCOUNT` is the limit. Accounts do not share
  Containers, because uploads are untrusted and a job holds signed URLs to its account's files. A
  workflow that finds them all busy sleeps and asks again instead of failing, since an import can
  send thousands of files at once.

## Self-hosting

- **Forks opt in to every workflow.** Upstream's distribution jobs (client builds, image
  publishing, versioning, releases) would fail or publish in a fork, so they run only where
  `STREAMIST_DISTRIBUTION=true`, and deployment only where `STREAMIST_DEPLOY=true`. A repository
  variable is used instead of comparing `github.repository`, so a fork can opt in without editing
  files that would conflict when it syncs.
- **Publishing a release moves `stable` with the maintainer's credentials, not from a workflow.**
  GitHub refuses a push with a workflow's own token when it changes workflow files that no longer
  match another branch, so the push would fail whenever `main` changed a workflow between the
  release commit and its publication. That token cannot get the permission, and a personal token
  would be one more secret to keep.
- **Ceilings and rate limits protect the instance; they are not quotas.** Streamist has no plans,
  so every limit is one fixed value for all accounts, chosen far above personal use and kept in
  one place (`LIMITS`, `rate-limits.config.ts`). They bound what makes the instance slow or
  expensive: snapshot size (images, playlists, tags), Durable Object storage, and request volume.
  Do not make them per-user settings; raise a value instead if real use reaches it.
- **Registration only through single-use links.** The setup link replaces typing the bootstrap
  token into a browser: that token also authorizes the deployment's internal endpoints and must
  stay with whoever deploys.
- **A backup is restored into a new Durable Object, and the account is then pointed at it.** The
  library in use stays whole until the restored one was checked, and afterwards to go back to, so
  no maintenance mode is needed: only the background work of the library not in use is held, because
  it would delete media that the other still names. Restoring is an operator's task, so it has a
  token and endpoints of its own, which exist only while the deployment sets them, and no command,
  tool or page.

## Caching

- **Snapshot keys are immutable.** KV keys contain the library revision (and, for signed
  snapshots, a four-hour window), so KV's eventual consistency can never serve revision N−1 for
  N and nothing needs invalidation. The Durable Object's memory is only a hot cache because
  hibernation discards it.
- **Signed URL lifetimes overlap.** R2 URLs live six hours and signed snapshots are reused for
  four, so any URL handed out has at least two hours left.
- **Media bytes are never stored in KV.** The Worker reads them from R2, including
  byte ranges, and serves them from the app's origin; presigned R2 URLs are only for downloads and
  transcoding. Cache Storage is the only offline media
  cache in the browser.

## Library model

- **Each type of entity has its own table, and `records` remembers every ID.** Foreign keys tie live
  entities to each other, so a deleted one leaves its table at once; its row in `records` stays, so
  that the ID is never used again, and the trash keeps what a restore needs as JSON. Values that may
  grow, such as kinds and roles, have no CHECK: SQLite in Durable Objects cannot change one, and
  rebuilding a table that others refer to deletes their rows without an error. A library belongs to
  one account, which `library_state` names once.
- **Playlist order uses private Fraci keys** stored as SQLite BLOBs, so a move writes one row.
  Snapshots expose ordered ID arrays and sync events expose anchors, so clients never depend on
  the key encoding.
- **Playlists order entries, not tracks.** A track may appear more than once, so each
  appearance has its own entry ID, and removing or moving one leaves the other appearances in
  place.
- **Credits are the only artist reference.** An album or track is filed under its first
  `primary` credit; there is no separate primary-artist field to drift from the credits. Roles
  are a fixed vocabulary that the apps can group and translate, and `roleLabel` keeps the
  wording a release prints ("Strings arrangement") without adding roles. A join belongs to the
  credit it introduces, so reordering or removing credits keeps each join with its credit.
- **Images belong to exactly one owner and have no order.** Album, artist, and playlist images
  carry at most one display role each (`artwork`, `heroBackground`). There is no shared image
  set; add one only if cross-owner sharing becomes a requirement.
- **A stored file stays while something uses it, whatever it was imported with.** Tracks use audio,
  images use pictures, audio uses its CUE sheet, and an album uses its attachments. A CUE sheet is no
  attachment, because the tracks it cuts may be moved to another album.
- **Attachments belong to one album and live apart from their import.** A rip log or a booklet
  describes the release, so it stays while the album does, even when the tracks it came with are
  deleted. Lyrics files are attachments too: their text is copied to the tracks, which then change
  apart from them. An attachment is stored as it came and never transcoded, so adding one makes no
  job. Scans that are images go to the album's images instead, which render them.
- **Embedded pictures become originals of their own.** Each picture an audio file embeds is
  stored as the tags hold it, as a source file derived from the audio file, so it can be
  downloaded and rendered again without the audio, and an import keeps one image of a picture
  however many files or folders carry it. Commands are planned before the file is read, so each
  audio file gets room for `LIMITS.embeddedPictures` (48) pictures, fewer when a CUE sheet's
  tracks leave less of a transcoder request's 512 outputs, and more are reported beyond. The room
  is only a number: the IDs and object keys of a picture's outputs are derived from the job item,
  and records exist only for pictures a file holds, because storing every unused output would make
  the records of 100,000 tracks reach the 10 GB a library may hold.
- **Albums hold the release date; a track holds one only when it differs**, as a compilation's
  tracks do. Keeping it on every track would make correcting an album's year an edit of each
  track, and leave no single date when tracks disagree. Precision comes from how the date was
  written (`2001`, `2001-02`); there is no separate display text, since the original wording is
  kept with the source file's tags.
- **Tags are entities, separate from file genres.** A track's effective tags are its own plus its
  album's. An exclusion wins over an inclusion so that "exclude R18" hides a track that
  "include vocals" also matches.
- **Search knows readings, not languages.** A match is as written, as written but for spaces and
  punctuation, by each of its words in any order, or by reading, in that order. Only the last
  depends on a language, and each language that needs it is one part under
  `packages/core/src/search/`, such as `ja/`, that says whether what was typed can be a reading
  of its own. The letters typed decide, not the language of the page, since a library holds more
  languages than its owner's.
- **Japanese search tries every reading of a kanji instead of guessing one.** Morphological
  analyzers settle on one reading, which is mostly right for titles and often wrong for names
  (陽菜, 結衣), and their dictionaries take about 18 MB. A table of the readings of single kanji
  takes about 50 KB compressed and needs nothing stored with the library. The price is that short
  queries find more than was meant. `WORD_READINGS` holds only everyday words, so that the code
  does not become a dictionary: rare names and readings that only a title gives a word go into
  sort names, which search looks in whatever the language.
- **Search takes the forms of a kanji for one**, such as 髙 and 高 or 櫻 and 桜: which form a name
  is tagged with differs between releases, and not every keyboard types them all. Each form has one
  common kanji; joining every pair of the source data would make 堺 the same as 界.
- **Edits that choose tracks by a query do not search.** What a search finds too much of is seen
  and skipped; an edit changes it. So `tracksToEdit` compares titles and artist names as the names
  of tags are compared, by width and case alone, and stays that way however lenient search gets.
  To change what a search found, its track IDs are passed instead.
- **Changes that cannot be undone have previews, not a dry-run flag.** Merges and edits of many
  tracks do not go to the trash. An agent previews them with a tool of its own that only reads: a
  flag would make trying a change a destructive call, which needs edit rights and a confirmation.
  A preview is read off the writes that the change would make, artists left without a credit
  included, so the two cannot differ. Merges take a key that proves the preview was read; an edit
  of many tracks takes only the preview's revision, since it is often a small one.

## Native apps and authentication

- **A small fixed-profile OAuth server instead of Better Auth.** Streamist has a few fixed
  first-party public clients and a fixed set of scopes. Revisit if third-party clients, OIDC
  federation, or delegated scope administration become requirements.
- **The Android app returns from sign-in through its custom scheme, not an App Link.** An App
  Link needs its host in the app's manifest when the app is built, so a released app could verify
  only one instance, while any self-hosted instance must work with it. The scheme is safe with
  PKCE, and the debug build uses a scheme of its own. Revisit if Android offers verified links for
  hosts chosen after install.
- **No token carries `passkeys:write`.** Only a browser session adds, renames or removes a
  passkey; a token with `signins:read` sees their names. A passkey is how the account signs in, so
  a leaked app, CLI or agent token that could add one would keep the account after it is revoked.
  Sessions and connected apps (`signins:write`) are open to tokens, even for agents: ending one
  never grants access, and an account holder with several agents wants them to tidy up after
  themselves.
- **Only a browser session changes what a connected app may do** (`grants:write`). With
  `signins:write` a token could grant itself or another agent the rest. The account holder may give
  more than the client asked for: an agent does not know of a scope added after it signed in, and
  tools it lacks a scope for are not listed to it, so it would never ask.
- **Deletions go to a trash instead of behind a `library:delete` scope.** A scope would not tell
  an agent's mistake from an intended deletion, and merges lose as much as deletes do; what
  cannot be lost is the originals. So every delete command keeps what it removed, files included,
  for 30 days, and `library:write` restores it. Only purging early is final, and no token carries
  `library:purge`, for the same reason as `passkeys:write`: a leaked token or a mistaken agent can
  then delete only what can still be brought back. The trash records what a deletion removed
  rather than marking entities as trashed, so no reader of the library has to skip them, and a
  restore is synced as ordinary puts. Merges and the system's own clean-up stay immediate.
- **The playback history has scopes of its own.** What someone played, and when, says more about
  them than their library does, so `library:read` does not include it, and agents that were
  connected before it existed do not see it. SQL cannot be checked table by table before it runs, so
  callers with `history:read` query a separate copy rather than one with rows they must not ask
  for. No token carries `history:purge`, for the same reason as `library:purge`: there is no trash
  for the history, which exists to be forgotten when its owner says so.
- **The trash's originals download through the Worker, not presigned R2 links.** The archive
  link checks on every request that the trash still holds the files, so purging a deletion ends
  its links at once; a presigned link would outlive the purge, and the purge would have to wait
  for it.
- **The instance owner may let the CLI or an agent invite members** (`members:write`). An account
  made through a link outlives the token, but it is a separate account that never reaches the
  owner's library, so the owner decides on the consent page, where it starts unchecked. Scopes
  have no per-client ceiling: the CLI is run by people and agents alike. Removing a member is left
  for account deletion, which must also remove its library.
- **Agents choose a profile per call; no token is bound to one.** The CLI and the MCP tools act as
  the owner unless a call names a profile. Profiles are visibility policies, not a security
  boundary: a token of the account reaches every profile anyway, so a token bound to one would
  promise a restriction that nothing else keeps. Revisit together with whether profiles should
  become a boundary. A page's WebMCP tools act as the page's profile, which a native page's path
  names.
- **A device-bound session keeps no long-lived cookie beside it.** Chrome's guide suggests one
  for when renewal fails, but a copied fallback would be the long-lived bearer credential DBSC is
  there to remove, and the browser session is the one credential that manages passkeys. A browser
  whose key stops working signs in again instead. Binding is offered only when signing in, so
  sessions from before it stay unbound until they end.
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
  request already consumes a single-use authorization code or refresh token. A software keystore
  key still binds: it cannot be copied out as a file, only used by a process on the device. The CLI
  holds no keystore key and sends no proof, so its sign-ins stay unbound.
- **Platform credential stores instead of Stronghold.** Only a refresh token is stored, and the
  OS stores are a stronger boundary than a second vault with its own key bootstrap.
- **The CLI signs in over SSH with a code to paste, not the device flow.** The browser cannot return
  to a loopback address on another computer, so the instance's own page shows the authorization code.
  It keeps the consent page, the single-use code and PKCE as they are. The device flow would add
  endpoints, polling and stored state, and is the easier one to abuse: a victim only has to approve a
  request that someone else started, while here they would also have to hand over the code.
- **On Linux without a Secret Service, the CLI keeps its sign-in in a plain file.** The kernel's
  keyring, which the keyring library falls back to, loses it when the SSH connection ends, after a
  restart or after three idle days, or refuses it in a container. Encrypting the file would need a
  key kept beside it. A Secret Service that is only locked is an error, so that a sign-in never
  becomes less protected without notice.
- **Client ID Metadata Documents, not dynamic client registration, for third-party MCP clients.** A
  metadata client stores nothing until someone signs in with it, while open registration would let
  anyone fill the accounts database with clients. MCP clients try a metadata document before
  registration. A metadata client gets the scopes of Streamist's own MCP client, since the
  document's name is only a claim; its host is what the consent page vouches for. Documents are kept
  in D1 rather than the Cache API because the cache is per data center and token renewals would then
  refetch them. Revisit if a client Streamist must support can only register dynamically.
- **The native host keeps the saved music and a library copy in SQLite; edits that wait stay in
  Dexie.** The host has to render pages and download without a connection and whatever page the
  window shows, which the WebView's storage cannot serve. The copy is taken from the API answers
  that pass through the host, so pages need nothing of their own for it. Waiting edits are
  validated, applied for display and sent by code shared with the Web. Revisit if edits must be
  sent while no page is open, or Android Auto must show them.
- **Platform-native playback** (Media3 on Android, Windows MediaPlayer) behind thin bridges, not
  a cross-platform audio wrapper that would hide the APIs OS integration needs.
- **The Windows title bar is drawn by the pages, with windows of our own over its buttons.** WebView2
  can draw the system's buttons over a page (Window Controls Overlay), which would replace both, but
  has that only in prerelease SDKs, which wry cannot use. Tauri's overlay title bar is for macOS. The
  plugins that add the snap layouts do it the same way as we do, with more than is needed. Revisit
  when the overlay is in a stable SDK.
- **Playback devices meet in a Durable Object over hibernatable WebSockets, not WebRTC.**
  Discovery and signaling would need the hub anyway. An idle hibernated connection is billed
  only when it connects and when it sends a message (at 20:1); outgoing messages and the
  automatic ping response are free. The hub is its own Durable Object so that waking it never
  runs the library's migrations or caches. Revisit if audio itself is streamed between devices.
- **The apps update themselves when told to, the Windows app without an Authenticode identity.** A
  key of its own signs the installer, and the app checks that before it runs one, so waiting for a
  certificate that individuals in many countries cannot get would protect nobody. Android itself
  accepts only a package signed with the key of the installed app. An app never updates unasked:
  that would stop the music, and could put it ahead of a server its owner has not updated. A bad
  release is followed by a new one, not rolled back.
