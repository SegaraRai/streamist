<script lang="ts">
  import type { Track } from "@streamist/client";
  import {
    formatReleaseDate,
    hasPlayableAudio,
    releaseDateFromText,
    sameReleaseDate,
  } from "@streamist/core/library";
  import { LIMITS } from "@streamist/core/limits";
  import { DEFAULT_LOCALE } from "@streamist/core/locale";
  import { TRASH_RETENTION_DAYS } from "@streamist/core/maintenance";
  import { decodeLyrics, parseLyrics } from "@streamist/core/media";
  import {
    GENRE_MAX_LENGTH,
    LONG_TEXT_MAX_LENGTH,
    LYRICS_MAX_LENGTH,
    TEXT_MAX_LENGTH,
  } from "@streamist/core/text";
  import { Trans, msg, t } from "lingui-for-svelte/macro";
  import { style, type StyleProps } from "stillwind/svelte";
  import { tick } from "svelte";

  import type { TrackText } from "#lib/api.ts";
  import { formatReleaseDay } from "#lib/dates.ts";
  import { LocalizedError, errorMessage } from "#lib/i18n.ts";
  import { collectionOptions } from "#lib/library/collection-options.svelte.ts";
  import { collectionLink } from "#lib/library/collection-ref.ts";
  import {
    creditDrafts,
    creditPayload,
    creditsAreValid,
    type CreditDraft,
  } from "#lib/library/credits.ts";
  import { useCurrentCollection } from "#lib/library/current-collection.ts";
  import { formatDuration } from "#lib/library/duration.ts";
  import { trackSubject } from "#lib/library/menu-subject.ts";
  import { formatSourceAudioInfo } from "#lib/library/source-info.ts";
  import FormLoading from "#lib/loading/FormLoading.svelte";
  import { shown } from "#lib/loading/load.ts";
  import { Loaded, useLoaded } from "#lib/loading/loaded.svelte.ts";
  import { Task } from "#lib/loading/task.svelte.ts";
  import OfflineMenuItems from "#lib/offline/OfflineMenuItems.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import TagChips from "#lib/tags/TagChips.svelte";
  import TagEditor from "#lib/tags/TagEditor.svelte";
  import { effectiveTags } from "#lib/tags/track-tags.ts";
  import ActionMenu from "#lib/ui/ActionMenu.svelte";
  import ActionSubmenu from "#lib/ui/ActionSubmenu.svelte";
  import Combobox from "#lib/ui/Combobox.svelte";
  import DestructiveConfirmDialog from "#lib/ui/DestructiveConfirmDialog.svelte";
  import { EditDraft } from "#lib/ui/edit-draft.svelte.ts";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";
  import ModalHeader from "#lib/ui/ModalHeader.svelte";
  import { scrollbar } from "#lib/ui/scrollbar.ts";

  import AddToPlaylistDialog from "./AddToPlaylistDialog.svelte";
  import CreditEditor from "./CreditEditor.svelte";
  import CreditList from "./CreditList.svelte";
  import LanguageField from "./LanguageField.svelte";
  import RecentPlaylists from "./RecentPlaylists.svelte";
  import ReleaseDateInput from "./ReleaseDateInput.svelte";

  let {
    track: shownTrack,
    context,
    playlistId,
    playlistEntryId,
    playlistIndex,
    playlistLength,
    triggerStyle,
    contextMenu = false,
    defaultMenu = false,
  }: {
    track: Track;
    context?: string;
    playlistId?: string | undefined;
    /** Playlist entry ID for this row; playlist actions target this entry rather than all copies of the track. */
    playlistEntryId?: string | undefined;
    playlistIndex?: number | undefined;
    playlistLength?: number | undefined;
    triggerStyle?: StyleProps;
    /** When true, omits the trigger button and opens only as a context menu at the pointer. */
    contextMenu?: boolean;
    defaultMenu?: boolean;
  } = $props();

  const app = useApp();
  const client = app.client;
  const isCurrent = useCurrentCollection();

  let addingToPlaylist = $state(false);
  /**
   * Currently mounted dialog (`"detail"`, `"delete"`, or null). Mounting dialogs lazily avoids
   * rendering hidden album pickers on every track row, which slows down list scrolling.
   */
  let opened = $state<"detail" | "delete" | null>(null);
  let menuOpen = $state(false);
  /** The track that the menu or a dialog was opened for. */
  let openedFor = $state.raw<Track>();
  // In the player, the next track may start while the menu or a dialog is open. They keep their
  // track, or an edit would be saved to a track that it was not made for.
  const track = $derived(
    openedFor && openedFor.id !== shownTrack.id && (menuOpen || opened || addingToPlaylist)
      ? openedFor
      : shownTrack,
  );

  const instanceId = $derived([context, playlistEntryId ?? track.id].filter(Boolean).join("-"));
  const bytes = $derived(
    new Intl.NumberFormat(app.user?.locale ?? DEFAULT_LOCALE, {
      style: "unit",
      unit: "byte",
      unitDisplay: "long",
    }),
  );

  let detail = $state<HTMLDialogElement>();
  let deleteDialog = $state<HTMLDialogElement>();

  /** Mounts and opens the requested dialog, then unmounts it when closed. */
  async function show(which: NonNullable<typeof opened>) {
    openedFor = track;
    opened = which;
    await tick();
    const dialog = {
      detail,
      delete: deleteDialog,
    }[which];
    if (!dialog) {
      return;
    }
    dialog.addEventListener(
      "close",
      () => {
        if (opened === which) {
          opened = null;
        }
      },
      { once: true },
    );
    dialog.showModal();
  }

  /** Serializes user-triggered actions in this component. */
  const task = new Task();
  /** Full track data including comment and lyrics, which are omitted from list responses. */
  const latest = new Loaded<{
    track: Track;
    /** Null if track text could not be fetched (for example, while offline, since only the server stores it). */
    text: TrackText | null;
  }>();

  const textFailed = $derived(latest.state.status === "ready" && latest.state.value.text === null);
  const error = $derived(
    task.error ??
      (latest.state.status === "failed"
        ? errorMessage(latest.state.error, msg`Could not load the track`)
        : textFailed
          ? msg`Could not load the comment and lyrics`
          : null),
  );
  /** Whether the latest track data has loaded and the form can be saved. */
  const editable = $derived(latest.state.status === "ready");
  /** Whether comment and lyrics loaded and can be edited (omitted from the save payload otherwise). */
  const textEditable = $derived(editable && !textFailed);

  let detailMode = $state<"view" | "edit">("view");
  let openedFromView = $state(false);
  let title = $state("");
  let sortTitle = $state("");
  let titleLanguage = $state("");
  let albumId = $state("");
  let credits = $state<CreditDraft[]>([]);
  let discNumber = $state("1");
  let trackNumber = $state("0");
  let releaseDate = $state("");
  let genre = $state("");
  let bpm = $state("");
  let comment = $state("");
  let lyrics = $state("");
  let lyricsInput = $state<HTMLInputElement>();
  let tagNames = $state<string[]>([]);

  // Number inputs turn into numbers once edited.
  const draft = new EditDraft(app.unsaved, () => [
    title,
    sortTitle,
    titleLanguage,
    albumId,
    creditPayload(credits),
    String(discNumber),
    String(trackNumber),
    releaseDate,
    genre,
    String(bpm ?? ""),
    comment,
    lyrics,
    tagNames,
  ]);

  /** The album of the track, or the one chosen while editing. */
  const album = useLoaded(
    () => (opened && ((detailMode === "edit" && albumId) || track.albumId)) || null,
    (id) => app.library.findCollection("album", id),
  );
  const shownAlbum = $derived(shown(album.state));
  const albums = collectionOptions(app.library, {
    kind: () => "album",
    detail: ({ artist }) => artist,
  });

  const effectiveReleaseDate = $derived(track.releaseDate ?? track.albumReleaseDate ?? null);
  const combinedTags = $derived(effectiveTags(track));

  /** Creates a new album credited to the track's primary artists and assigns the track to it. */
  async function createAlbum(albumTitle: string) {
    const primary = creditPayload(credits, app.library.artistNames).filter(
      ({ role }) => role === "primary",
    );
    if (!primary.length) {
      task.error = msg`Credit a primary artist first; a new album takes the track's primary artists.`;
      return;
    }
    await task.run(
      async () => {
        const created = await app.library.createAlbum(albumTitle, primary);
        if (created) {
          albumId = created;
        }
      },
      msg`Could not create the album`,
    );
  }

  /** Fetches the latest track data and passes it to `done`, since list data may be stale. */
  function readLatest(done?: (track: Track) => void) {
    comment = "";
    lyrics = "";
    const target = track;
    void latest.load(
      async () => {
        const read = await app.library.latestTrack(target);
        return {
          track: read,
          text: await app.player.trackText(read).catch(() => null),
        };
      },
      {
        keep: false,
        done: (read) => {
          comment = read.text?.comment ?? "";
          lyrics = read.text?.lyrics ?? "";
          done?.(read.track);
        },
      },
    );
  }

  /** Decodes a local lyrics file into the form field so it can be reviewed and saved. */
  async function loadLyrics(file: File) {
    await task.run(
      async () => {
        if (file.size > LIMITS.textFileBytes) {
          throw new LocalizedError(msg`The lyrics are too long`);
        }
        const decoded = decodeLyrics(await file.arrayBuffer());
        if (decoded.length > LYRICS_MAX_LENGTH) {
          throw new LocalizedError(msg`The lyrics are too long`);
        }
        lyrics = decoded;
      },
      msg`Could not read the file`,
    );
  }

  function openDetails() {
    detailMode = "view";
    openedFromView = false;
    task.error = null;
    readLatest();
    void show("detail");
  }

  function beginEdit(fromView = false) {
    const { state } = latest;
    task.error = null;
    detailMode = "edit";
    openedFromView = fromView;
    if (fromView && state.status === "ready" && state.value.text) {
      // An edit that was discarded may have changed them.
      comment = state.value.text.comment ?? "";
      lyrics = state.value.text.lyrics ?? "";
      fill(state.value.track);
      return;
    }
    // Displays cached data immediately and enables editing once fresh data loads.
    fill(track);
    readLatest(fill);
    if (!fromView) {
      void show("detail");
    }
  }

  function fill(from: Track) {
    title = from.title;
    sortTitle = from.sortTitle ?? "";
    titleLanguage = from.titleLanguage ?? "";
    albumId = from.albumId ?? "";
    app.library.rememberArtists(from.credits ?? []);
    credits = creditDrafts(from.credits ?? []);
    discNumber = String(from.discNumber ?? 1);
    trackNumber = String(from.trackNumber ?? 0);
    releaseDate = from.releaseDate ? formatReleaseDate(from.releaseDate) : "";
    genre = from.genre ?? "";
    bpm = from.bpm === null || from.bpm === undefined ? "" : String(from.bpm);
    tagNames = (from.tags ?? []).map((tag) => tag.name);
    draft.filled();
  }

  /** Returns the track's own release date, or null when it matches the album's release date. */
  function ownReleaseDate() {
    const date = releaseDateFromText(releaseDate);
    return albumId === track.albumId && sameReleaseDate(date, track.albumReleaseDate ?? null)
      ? null
      : date;
  }

  async function save() {
    const saved = await task.run(
      async () => {
        if (!creditsAreValid(credits)) {
          throw new LocalizedError(
            msg`Choose an artist for every contributor and credit a primary artist`,
          );
        }
        await app.library.updateTrack(track.id, {
          title: title.trim(),
          sortTitle: sortTitle.trim() || null,
          titleLanguage: titleLanguage.trim() || null,
          albumId,
          credits: creditPayload(credits, app.library.artistNames),
          discNumber: Number(discNumber),
          trackNumber: Number(trackNumber),
          releaseDate: ownReleaseDate(),
          genre: genre.trim() || null,
          bpm: bpm ? Number(bpm) : null,
          ...(textEditable && {
            comment: comment || null,
            lyrics: lyrics || null,
          }),
          tagIds: await app.library.resolveTagIds(tagNames),
        });
      },
      msg`Could not save track`,
    );
    if (saved) {
      detail?.close();
    }
  }

  async function saveFile(quality: "original" | "encoded") {
    await task.run(
      async () => {
        const { saved } = await app.library.saveMedia([track.id], quality);
        if (saved === 0) {
          throw new LocalizedError(msg`This file is not available`);
        }
      },
      msg`Could not export the file`,
    );
  }

  async function saveCueSheet(path: string) {
    await task.run(
      async () => {
        await app.library.saveMediaPath(path);
      },
      msg`Could not export the file`,
    );
  }

  async function addToPlaylist(targetPlaylistId: string) {
    await task.run(
      async () => {
        await app.library.addTrackToPlaylist(targetPlaylistId, track.id);
      },
      msg`Could not save track`,
    );
  }

  function openOtherPlaylists() {
    openedFor = track;
    addingToPlaylist = true;
  }

  function openDelete() {
    void show("delete");
  }

  async function confirmDelete() {
    await app.library.deleteTrack(track.id);
  }

  async function moveInPlaylist(direction: -1 | 1) {
    if (!playlistId || !playlistEntryId) {
      return;
    }
    await task.run(
      async () => {
        await app.library.movePlaylistEntry(playlistId, playlistEntryId, direction);
      },
      msg`Could not reorder the playlist`,
    );
  }
</script>

{#snippet ellipsis()}
  <span {...style("icon-lucide--ellipsis flex-none text-lg")}></span>
{/snippet}

<ActionMenu
  id={`track-actions-${instanceId}`}
  label={$t`Actions for ${track.title}`}
  plain={!defaultMenu}
  fillsRow={!defaultMenu}
  trigger={contextMenu ? undefined : ellipsis}
  {triggerStyle}
  {defaultMenu}
  subject={trackSubject(track)}
  bind:open={
    () => menuOpen,
    (open) => {
      if (open) {
        openedFor = track;
      }
      menuOpen = open;
    }
  }
>
  <button
    {...style("action-menu-item")}
    type="button"
    aria-keyshortcuts="n"
    onclick={() => {
      app.player.playNextAfterCurrent(track);
    }}
  >
    <span {...style("icon-lucide--step-forward")}></span>
    {app.player.current?.id === track.id ? $t`Play again next` : $t`Play next`}
  </button>
  {#if app.canEditLibrary}
    <ActionSubmenu
      id={`track-playlist-${instanceId}`}
      label={$t`Add to playlist`}
      shortcut="l"
      icon={style("icon-lucide--list-plus")}
    >
      <RecentPlaylists
        disabled={task.running}
        onselect={(target) => {
          void addToPlaylist(target);
        }}
        onother={openOtherPlaylists}
      />
    </ActionSubmenu>
  {/if}
  <OfflineMenuItems ids={hasPlayableAudio(track) ? [track.id] : []} />
  {#if app.canExport}
    <ActionSubmenu
      id={`track-save-${instanceId}`}
      label={$t`Export file`}
      shortcut="x"
      icon={style("icon-lucide--hard-drive-download")}
      disabled={!track.sourceFile?.downloadPath && !track.variants?.length}
    >
      <button
        {...style("action-menu-item")}
        type="button"
        disabled={!track.sourceFile?.downloadPath}
        onclick={() => {
          void saveFile("original");
        }}
      >
        <span {...style("icon-lucide--file")}></span>
        {$t`Original`}
      </button>
      <button
        {...style("action-menu-item")}
        type="button"
        disabled={!track.variants?.length}
        onclick={() => {
          void saveFile("encoded");
        }}
      >
        <span {...style("icon-lucide--file-down")}></span>
        {$t`Encoded`}
      </button>
    </ActionSubmenu>
  {/if}
  <div {...style("action-menu-divider")} role="separator"></div>
  <button
    {...style("action-menu-item")}
    aria-keyshortcuts="i"
    type="button"
    onclick={() => {
      openDetails();
    }}
  >
    <span {...style("icon-lucide--info")}></span>
    {$t`Details`}
  </button>
  {#if app.canEditLibrary}
    <button
      {...style("action-menu-item")}
      aria-keyshortcuts="e"
      type="button"
      onclick={() => {
        beginEdit(false);
      }}
    >
      <span {...style("icon-lucide--pencil")}></span>
      {$t`Edit`}
    </button>
  {/if}
  {#if app.canEditLibrary}
    <a {...style("action-menu-item")} aria-keyshortcuts="v" href={client.href("/profiles")}>
      <span {...style("icon-lucide--users-round")}></span>
      {$t`Profile visibility`}
    </a>
  {/if}
  {#if app.canEditLibrary && playlistId && playlistEntryId}
    <div {...style("action-menu-divider")} role="separator"></div>
    <button
      {...style("action-menu-item")}
      type="button"
      disabled={task.running || playlistIndex === undefined || playlistIndex === 0}
      onclick={() => {
        void moveInPlaylist(-1);
      }}
    >
      <span {...style("icon-lucide--arrow-up")}></span>
      {$t`Move track up`}
    </button>
    <button
      {...style("action-menu-item")}
      type="button"
      disabled={
        task.running ||
        playlistIndex === undefined ||
        playlistLength === undefined ||
        playlistIndex === playlistLength - 1
      }
      onclick={() => {
        void moveInPlaylist(1);
      }}
    >
      <span {...style("icon-lucide--arrow-down")}></span>
      {$t`Move track down`}
    </button>
    <button
      {...style("action-menu-item")}
      aria-keyshortcuts="r"
      type="button"
      onclick={() => {
        void app.library.removePlaylistEntry(playlistId, playlistEntryId);
      }}
    >
      <span {...style("icon-lucide--trash-2")}></span>
      {$t`Remove from this playlist`}
    </button>
  {/if}
  {#if app.canEditLibrary}
    <div {...style("action-menu-divider")} role="separator"></div>
    <button
      {...style("text-danger action-menu-item")}
      aria-keyshortcuts="d"
      type="button"
      onclick={openDelete}
    >
      <span {...style("icon-lucide--trash-2")}></span>
      {$t`Delete from library`}
    </button>
  {/if}
  {#if error}
    <small role="alert" {...style("text-danger")}>
      {typeof error === "string" ? error : $t(error)}
    </small>
  {/if}
</ActionMenu>

{#if opened === "detail"}
  <ModalDialog
    bind:element={detail}
    labelledby={`track-dialog-title-${instanceId}`}
    wide
    dismissible={detailMode === "view"}
    {draft}
  >
    {#if detailMode === "view"}
      <div {...style("modal-form")}>
        <ModalHeader id={`track-dialog-title-${instanceId}`}>
          {track.title}
        </ModalHeader>
        <dl {...style("definition-list")}>
          {#if track.credits?.length}
            <CreditList
              credits={track.credits}
              onnavigate={() => {
                detail?.close();
              }}
            />
          {:else}
            <div {...style("definition-row")}>
              <dt {...style("definition-term")}>
                {$t`Artist`}
              </dt>
              <dd {...style("definition-value")}>
                {track.artist}
              </dd>
            </div>
          {/if}
          <div {...style("definition-row")}>
            <dt {...style("definition-term")}>
              {$t`Album`}
            </dt>
            <dd {...style("definition-value")}>
              {#if track.albumId && !isCurrent({ kind: "album", id: track.albumId })}
                <a
                  {...style("link-muted")}
                  {...collectionLink(client, { kind: "album", id: track.albumId })}
                  onclick={() => {
                    detail?.close();
                  }}
                >
                  {track.album}
                </a>
              {:else if track.albumId}
                <span {...style("text-muted")}>{track.album}</span>
              {:else}
                {track.album}
              {/if}
            </dd>
          </div>
          {#if effectiveReleaseDate}
            <div {...style("definition-row")}>
              <dt {...style("definition-term")}>
                {$t`Release date`}
              </dt>
              <dd {...style("tabular-nums definition-value")}>
                {formatReleaseDay(effectiveReleaseDate, app.user?.locale)}
              </dd>
            </div>
          {/if}
          <div {...style("definition-row")}>
            <dt {...style("definition-term")}>
              {$t`Duration`}
            </dt>
            <dd {...style("tabular-nums definition-value")}>
              {formatDuration(track.duration)}
            </dd>
          </div>
          {#if track.genre}
            <div {...style("definition-row")}>
              <dt {...style("definition-term")}>
                {$t`Genre`}
              </dt>
              <dd {...style("definition-value")}>
                {track.genre}
              </dd>
            </div>
          {/if}
          {#if track.bpm !== null && track.bpm !== undefined}
            <div {...style("definition-row")}>
              <dt {...style("definition-term")}>
                {$t`BPM`}
              </dt>
              <dd {...style("tabular-nums definition-value")}>
                {track.bpm}
              </dd>
            </div>
          {/if}
          {#if combinedTags.length}
            <div {...style("definition-row")}>
              <dt {...style("definition-term")}>
                {$t`Tags`}
              </dt>
              <dd
                {...style("definition-value")}
                onclick={(event) => {
                  if ((event.target as Element | null)?.closest("a")) {
                    detail?.close();
                  }
                }}
              >
                <TagChips tags={combinedTags} />
              </dd>
            </div>
          {/if}
          {#if editable && comment}
            <div {...style("definition-row")}>
              <dt {...style("definition-term")}>
                {$t`Comment`}
              </dt>
              <dd {...style("whitespace-pre-wrap definition-value")}>
                {comment}
              </dd>
            </div>
          {/if}
          {#if editable && lyrics}
            <div {...style("definition-row")}>
              <dt {...style("definition-term")}>
                {$t`Lyrics`}
              </dt>
              <dd
                {@attach scrollbar()}
                {...style("overflow-y-auto max-h-72 whitespace-pre-wrap definition-value")}
              >
                {parseLyrics(lyrics).text}
              </dd>
            </div>
          {/if}
          <div {...style("definition-row")}>
            <dt {...style("definition-term")}>
              {$t`Source`}
            </dt>
            <dd {...style("definition-value")}>
              {#if track.sourceFile}
                <span {...style("block wrap-break-word")}>
                  {track.sourceFile.filename}
                </span>
                <span {...style("flex flex-wrap gap-x-4 text-sm text-muted")}>
                  <span>
                    {track.sourceFile.mediaType}
                  </span>
                  <span {...style("tabular-nums")}>
                    {bytes.format(track.sourceFile.byteSize)}
                  </span>
                </span>
                {#if track.sourceFile.audio}
                  <span {...style("block text-sm text-muted tabular-nums")}>
                    {formatSourceAudioInfo(track.sourceFile.audio)}
                  </span>
                {/if}
                {#if app.canExport && track.sourceFile.downloadPath}
                  <button
                    {...style("mt-2 button-secondary")}
                    type="button"
                    onclick={() => {
                      void saveFile("original");
                    }}
                  >
                    {$t`Export original`}
                  </button>
                {/if}
              {:else}
                {$t`Original file unavailable`}
              {/if}
            </dd>
          </div>
          {#if track.sourceFile?.cueSheet}
            {const cueSheet = $derived(track.sourceFile.cueSheet)}
            <div {...style("definition-row")}>
              <dt {...style("definition-term")}>
                {$t`CUE sheet`}
              </dt>
              <dd {...style("definition-value")}>
                <span {...style("block wrap-break-word")}>
                  {cueSheet.filename}
                </span>
                <span {...style("block text-sm text-muted tabular-nums")}>
                  {bytes.format(cueSheet.byteSize)}
                </span>
                {#if app.canExport && cueSheet.downloadPath}
                  {const path = $derived(cueSheet.downloadPath)}
                  <button
                    {...style("mt-2 button-secondary")}
                    type="button"
                    onclick={() => {
                      void saveCueSheet(path);
                    }}
                  >
                    {$t`Export CUE sheet`}
                  </button>
                {/if}
              </dd>
            </div>
          {/if}
        </dl>
        <h3 {...style("mt-3 text-sm")}>
          {$t`Available versions (${app.formatCount(track.variants?.length ?? 0)})`}
        </h3>
        <div {...style("grid mt-4 grid-cols-2 gap-2 max-split:grid-cols-1")}>
          {#each track.variants ?? [] as variant}
            <article
              {...style("grid min-w-0 p-3 gap-1 bg-raised rounded-ui-sm border border-line")}
            >
              <span {...style("flex items-center justify-between gap-2")}>
                <strong {...style("tabular-nums")}>
                  {variant.bitrateKbps
                    ? `${variant.label} · ${String(variant.bitrateKbps)} kbps`
                    : variant.label}
                </strong>
                <span {...style("chip")}>
                  {variant.purpose === "download" ? $t`For export` : $t`For streaming`}
                </span>
              </span>
              <small {...style("flex justify-between gap-2 text-muted")}>
                <span>
                  {variant.mediaType}
                </span>
                <span {...style("tabular-nums")}>
                  {bytes.format(variant.byteSize)}
                </span>
              </small>
            </article>
          {/each}
        </div>
        {#if error}
          <p role="alert" {...style("text-danger")}>
            {typeof error === "string" ? error : $t(error)}
          </p>
        {/if}
        <div {...style("modal-actions")}>
          <button
            {...style("button-secondary")}
            type="button"
            onclick={() => {
              detail?.close();
            }}
          >
            {$t`Close`}
          </button>
          {#if app.canManageLibrary}
            <button
              {...style("button-primary")}
              type="button"
              onclick={() => {
                beginEdit(true);
              }}
            >
              {$t`Edit`}
            </button>
          {/if}
        </div>
      </div>
    {:else}
      <form
        {...style("modal-form")}
        onsubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <ModalHeader id={`track-dialog-title-${instanceId}`}>
          <Trans>Edit <strong>{track.title}</strong></Trans>
        </ModalHeader>
        <fieldset
          {...style("grid min-w-0 gap-4")}
          disabled={!app.canManageLibrary || !editable}
          aria-busy={latest.state.status === "loading"}
        >
          <div {...style("grid grid-cols-2 gap-4 max-split:grid-cols-1")}>
            <label {...style("form-field")}>
              {$t`Title`}
              <input
                {...style("form-control")}
                maxlength={TEXT_MAX_LENGTH}
                required
                bind:value={title}
              />
            </label>
            <label {...style("form-field")}>
              {$t`Sort title`}
              <input
                {...style("form-control")}
                maxlength={TEXT_MAX_LENGTH}
                bind:value={sortTitle}
              />
            </label>
            <LanguageField
              id={`track-${instanceId}-language`}
              label={$t`Title language`}
              bind:value={titleLanguage}
              inherited={shownAlbum?.id === albumId ? shownAlbum.titleLanguage : null}
            />
            <label {...style("form-field")}>
              {$t`Album`}
              <Combobox
                id={`track-${instanceId}-album`}
                label={$t`Album`}
                placeholder={$t`Search or create an album`}
                maxlength={TEXT_MAX_LENGTH}
                required
                options={albums.options}
                search={albums.search}
                selected={albumId || null}
                selectedLabel={albumId === track.albumId ? track.album : undefined}
                onselect={(option) => {
                  albumId = option.id;
                }}
                oncreate={(albumTitle) => {
                  void createAlbum(albumTitle);
                }}
              />
            </label>
            <label {...style("form-field")}>
              {$t`Disc number`}
              <input
                {...style("form-control")}
                type="number"
                min="1"
                max={LIMITS.trackNumber}
                required
                bind:value={discNumber}
              />
            </label>
            <label {...style("form-field")}>
              {$t`Track number`}
              <input
                {...style("form-control")}
                type="number"
                min="0"
                max={LIMITS.trackNumber}
                required
                bind:value={trackNumber}
              />
            </label>
            <label {...style("form-field")}>
              {$t`Release date, if not the album's`}
              <ReleaseDateInput
                placeholder={
                  track.albumReleaseDate ? formatReleaseDate(track.albumReleaseDate) : undefined
                }
                bind:value={releaseDate}
              />
            </label>
            <label {...style("form-field")}>
              {$t`Genre`}
              <input {...style("form-control")} maxlength={GENRE_MAX_LENGTH} bind:value={genre} />
            </label>
            <label {...style("form-field")}>
              {$t`BPM`}
              <input
                {...style("form-control")}
                type="number"
                min="0.01"
                max={LIMITS.bpm}
                step="any"
                bind:value={bpm}
              />
            </label>
          </div>
          <CreditEditor bind:credits id={`track-${instanceId}`} />
          <TagEditor
            bind:names={tagNames}
            id={`track-${instanceId}`}
            inherited={(track.albumTags ?? []).map((tag) => tag.name)}
          />
          <label {...style("form-field")}>
            {$t`Comment`}
            <textarea
              {...style("form-control")}
              maxlength={LONG_TEXT_MAX_LENGTH}
              rows="3"
              disabled={!textEditable}
              bind:value={comment}
            ></textarea>
          </label>
          <div {...style("form-field")}>
            <div {...style("flex flex-wrap items-center justify-between gap-x-3 gap-y-1")}>
              <label for={`track-lyrics-${instanceId}`}>
                {$t`Lyrics`}
              </label>
              <button
                {...style("text-sm link disabled:opacity-50")}
                type="button"
                disabled={!textEditable}
                onclick={() => {
                  lyricsInput?.click();
                }}
              >
                {$t`Load an LRC file`}
              </button>
              <input
                bind:this={lyricsInput}
                {...style("hidden")}
                type="file"
                accept=".lrc,.txt"
                onchange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) {
                    void loadLyrics(file);
                  }
                }}
              />
            </div>
            <textarea
              {...style("form-control")}
              id={`track-lyrics-${instanceId}`}
              maxlength={LYRICS_MAX_LENGTH}
              rows="5"
              disabled={!textEditable}
              aria-describedby={`track-lyrics-hint-${instanceId}`}
              bind:value={lyrics}
            ></textarea>
            <small id={`track-lyrics-hint-${instanceId}`}>
              {$t`Lyrics in the LRC format follow the music.`}
            </small>
          </div>
        </fieldset>
        {#if error}
          <p role="alert" {...style("text-danger")}>
            {typeof error === "string" ? error : $t(error)}
          </p>
        {/if}
        <div {...style("modal-actions")}>
          <FormLoading of={latest} />
          <button
            {...style("button-secondary")}
            type="button"
            onclick={() => {
              if (openedFromView) {
                draft.leave(() => {
                  detailMode = "view";
                  task.error = null;
                });
              } else {
                detail?.requestClose();
              }
            }}
          >
            {openedFromView ? $t`Back` : $t`Cancel`}
          </button>
          {#if app.canManageLibrary}
            <button {...style("button-primary")} type="submit" disabled={!editable || task.running}>
              {task.running ? $t`Saving…` : $t`Save`}
            </button>
          {/if}
        </div>
      </form>
    {/if}
  </ModalDialog>
{/if}

<AddToPlaylistDialog
  bind:open={addingToPlaylist}
  id={`track-add-${instanceId}`}
  trackIds={[track.id]}
/>

{#if opened === "delete"}
  <DestructiveConfirmDialog
    bind:element={deleteDialog}
    labelledby={`track-delete-title-${instanceId}`}
    title={$t`Delete track?`}
    onconfirm={confirmDelete}
  >
    {#snippet children()}
      <p {...style("text-muted leading-relaxed")}>
        {$t`This track will be removed from your library and from every playlist, and moved to the trash, where you can restore it for ${TRASH_RETENTION_DAYS} days.`}
      </p>
      <section {...style("action-details-card")}>
        <span {...style("detail-label")}>
          {$t`Album`}
        </span>
        <strong>
          {track.album}
        </strong>
      </section>
      <section {...style("action-details-card")}>
        <span {...style("detail-label")}>
          {$t`Track`}
        </span>
        <strong>
          {track.title}
        </strong>
      </section>
    {/snippet}
  </DestructiveConfirmDialog>
{/if}
