<script lang="ts">
  import {
    TRASH_RETENTION_DAYS,
    formatReleaseDate,
    releaseDateFromText,
    sameReleaseDate,
  } from "@streamist/core";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style, type StyleProps } from "stillwind/svelte";
  import { tick } from "svelte";

  import { LocalizedError, errorMessage, type UiMessage } from "#lib/i18n.ts";
  import {
    creditDrafts,
    creditPayload,
    creditsAreValid,
    type CreditDraft,
  } from "#lib/library/credits.ts";
  import { formatDuration } from "#lib/library/duration.ts";
  import OfflineMenuItems from "#lib/offline/OfflineMenuItems.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import TagEditor from "#lib/tags/TagEditor.svelte";
  import type { Track } from "#lib/types.ts";

  import ActionMenu from "../ui/ActionMenu.svelte";
  import ActionSubmenu from "../ui/ActionSubmenu.svelte";
  import DestructiveConfirmDialog from "../ui/DestructiveConfirmDialog.svelte";
  import ModalDialog from "../ui/ModalDialog.svelte";
  import CreditEditor from "./CreditEditor.svelte";
  import ReleaseDateInput from "./ReleaseDateInput.svelte";

  const app = useApp();
  const client = app.client;

  const bytes = $derived(
    new Intl.NumberFormat(app.user?.locale ?? "en", {
      style: "unit",
      unit: "byte",
      unitDisplay: "long",
    }),
  );

  let {
    track,
    context,
    playlistId,
    playlistEntryId,
    playlistIndex,
    playlistLength,
    triggerStyle,
    contextMenu = false,
  }: {
    track: Track;
    context?: string;
    playlistId?: string;
    /** The entry this row shows; playlist actions apply to it, not to every copy of the track. */
    playlistEntryId?: string;
    playlistIndex?: number;
    playlistLength?: number;
    triggerStyle?: StyleProps;
    /** Opens only at the pointer, from a right click on the track, without a button. */
    contextMenu?: boolean;
  } = $props();

  const instanceId = $derived([context, playlistEntryId ?? track.id].filter(Boolean).join("-"));
  let detail = $state<HTMLDialogElement>();
  let playlistDialog = $state<HTMLDialogElement>();
  let deleteDialog = $state<HTMLDialogElement>();
  /**
   * The dialog that is open. Only it exists: a list renders this menu on every row, where closed
   * dialogs, with a choice of every album, made scrolling slow.
   */
  let opened = $state<"detail" | "playlist" | "delete" | null>(null);

  /** Adds a dialog to the page and opens it; it leaves the page again once closed. */
  async function show(which: NonNullable<typeof opened>) {
    opened = which;
    await tick();
    const dialog = {
      detail,
      playlist: playlistDialog,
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
  let busy = $state(false);
  let saving = $state(false);
  let error = $state<UiMessage | null>(null);
  let title = $state("");
  let sortTitle = $state("");
  let albumId = $state("");
  let credits = $state<CreditDraft[]>([]);
  let discNumber = $state("1");
  let trackNumber = $state("0");
  let releaseDate = $state("");
  let genre = $state("");
  let bpm = $state("");
  let comment = $state("");
  let lyrics = $state("");
  // The snapshot has no comment or lyrics; saving leaves them alone until they are read.
  let textLoaded = $state(false);
  let tagNames = $state<string[]>([]);
  const recentPlaylists = $derived(app.library.recentPlaylists());
  const allPlaylists = $derived(app.library.playlists());
  const otherPlaylists = $derived(
    allPlaylists.filter((playlist) => !recentPlaylists.some((recent) => recent.id === playlist.id)),
  );
  const album = $derived(
    track.albumId ? app.library.collectionById("album", track.albumId) : undefined,
  );

  function beginEdit() {
    title = track.title;
    sortTitle = track.sortTitle ?? "";
    albumId = track.albumId ?? "";
    credits = creditDrafts(track.credits ?? []);
    discNumber = String(track.discNumber ?? 1);
    trackNumber = String(track.trackNumber ?? 0);
    releaseDate = track.releaseDate ? formatReleaseDate(track.releaseDate) : "";
    genre = track.genre ?? "";
    bpm = track.bpm === null ? "" : String(track.bpm);
    comment = "";
    lyrics = "";
    textLoaded = false;
    error = null;
    const editing = track;
    app.player.trackText(editing).then(
      (text) => {
        if (track.id === editing.id) {
          comment = text.comment ?? "";
          lyrics = text.lyrics ?? "";
          textLoaded = true;
        }
      },
      (cause: unknown) => {
        error = errorMessage(cause, msg`Could not load the comment and lyrics`);
      },
    );
    tagNames = (track.tags ?? []).map((tag) => tag.name);
    void show("detail");
  }

  /** The date the track keeps: none when it is the album's own. */
  function ownReleaseDate() {
    const date = releaseDateFromText(releaseDate);
    return albumId === track.albumId && sameReleaseDate(date, track.albumReleaseDate ?? null)
      ? null
      : date;
  }

  async function save() {
    if (saving) {
      return;
    }
    error = null;
    saving = true;
    try {
      if (!creditsAreValid(credits)) {
        throw new LocalizedError(
          msg`Choose an artist for every contributor and credit a primary artist`,
        );
      }
      await app.library.updateTrack(track.id, {
        title: title.trim(),
        sortTitle: sortTitle.trim() || null,
        albumId,
        credits: creditPayload(credits),
        discNumber: Number(discNumber),
        trackNumber: Number(trackNumber),
        releaseDate: ownReleaseDate(),
        genre: genre.trim() || null,
        bpm: bpm ? Number(bpm) : null,
        ...(textLoaded ? { comment: comment || null, lyrics: lyrics || null } : {}),
        tagIds: await app.library.resolveTagIds(tagNames),
      });
      detail?.close();
    } catch (cause) {
      error = errorMessage(cause, msg`Could not save track`);
    } finally {
      saving = false;
    }
  }

  async function saveFile(quality: "original" | "encoded") {
    error = null;
    try {
      const { saved } = await app.library.saveMedia([track.id], quality);
      if (saved === 0) {
        error = msg`This file is not available`;
      }
    } catch (cause) {
      error = errorMessage(cause, msg`Could not export the file`);
    }
  }

  async function addToPlaylist(targetPlaylistId: string) {
    busy = true;
    error = null;
    try {
      await app.library.addTrackToPlaylist(targetPlaylistId, track.id);
      playlistDialog?.close();
    } catch (cause) {
      error = errorMessage(cause, msg`Could not save track`);
    } finally {
      busy = false;
    }
  }

  function openOtherPlaylists() {
    void show("playlist");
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
    busy = true;
    error = null;
    try {
      await app.library.movePlaylistEntry(playlistId, playlistEntryId, direction);
    } catch (cause) {
      error = errorMessage(cause, msg`Could not reorder the playlist`);
    } finally {
      busy = false;
    }
  }
</script>

{#snippet ellipsis()}
  <span {...style("icon-lucide--ellipsis flex-none text-lg")}></span>
{/snippet}

<ActionMenu
  id={`track-actions-${instanceId}`}
  label={$t`Actions for ${track.title}`}
  plain
  {triggerStyle}
  trigger={contextMenu ? undefined : ellipsis}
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
    {$t`Play next`}
  </button>
  {#if app.canManageLibrary}
    <ActionSubmenu
      id={`track-playlist-${instanceId}`}
      label={$t`Add to playlist`}
      icon={style("icon-lucide--list-plus")}
      disabled={!allPlaylists.length}
    >
      {#each recentPlaylists as playlist}
        <button
          {...style("action-menu-item")}
          type="button"
          disabled={busy}
          onclick={() => {
            void addToPlaylist(playlist.id);
          }}
        >
          <span {...style("icon-lucide--list-plus")}></span>
          <span {...style("truncate")}>
            {playlist.title}
          </span>
        </button>
      {/each}
      {#if otherPlaylists.length > 0}
        <div {...style("action-menu-divider")} role="separator"></div>
        <button {...style("action-menu-item")} type="button" onclick={openOtherPlaylists}>
          <span {...style("icon-lucide--list-filter")}></span>
          {$t`Other playlists`}
        </button>
      {/if}
    </ActionSubmenu>
  {/if}
  <OfflineMenuItems tracks={[track]} />
  <ActionSubmenu
    id={`track-save-${instanceId}`}
    label={$t`Export file`}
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
  <div {...style("action-menu-divider")} role="separator"></div>
  <button {...style("action-menu-item")} aria-keyshortcuts="e" type="button" onclick={beginEdit}>
    <span {...style(app.canManageLibrary ? "icon-lucide--pencil" : "icon-lucide--info")}></span>
    {app.canManageLibrary ? $t`Details and edit` : $t`Details`}
  </button>
  {#if app.canManageLibrary}
    <a {...style("action-menu-item")} aria-keyshortcuts="v" href={client.href("/profiles")}>
      <span {...style("icon-lucide--users-round")}></span>
      {$t`Profile visibility`}
    </a>
  {/if}
  {#if app.canManageLibrary && playlistId && playlistEntryId}
    <div {...style("action-menu-divider")} role="separator"></div>
    <button
      {...style("action-menu-item")}
      type="button"
      disabled={busy || playlistIndex === undefined || playlistIndex === 0}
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
      disabled={busy ||
        playlistIndex === undefined ||
        playlistLength === undefined ||
        playlistIndex === playlistLength - 1}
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
  {#if app.canManageLibrary}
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
  <ModalDialog bind:element={detail} labelledby={`track-dialog-title-${instanceId}`} wide>
    <form
      {...style("modal-form")}
      onsubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <header {...style("modal-header")}>
        <div>
          <span {...style("section-eyebrow")}>
            {$t`Track`}
          </span>
          <h2 id={`track-dialog-title-${instanceId}`} {...style("select-text")}>
            {track.title}
          </h2>
        </div>
      </header>
      <fieldset {...style("grid min-w-0 gap-4")} disabled={!app.canManageLibrary}>
        <div {...style("grid grid-cols-2 gap-4 max-sm:grid-cols-1")}>
          <label {...style("form-field")}>
            {$t`Title`}
            <input {...style("form-control")} maxlength="512" required bind:value={title} />
          </label>
          <label {...style("form-field")}
            >{$t`Sort title`}<input
              {...style("form-control")}
              bind:value={sortTitle}
              maxlength="512"
            /></label
          >
          <label {...style("form-field")}>
            {$t`Album`}
            <select {...style("form-control")} bind:value={albumId}>
              {#each app.library.albums() as album}
                <option value={album.id}>{album.title}</option>
              {/each}
            </select>
          </label>
          <label {...style("form-field")}>
            {$t`Disc number`}
            <input
              {...style("form-control")}
              type="number"
              min="1"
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
              required
              bind:value={trackNumber}
            />
          </label>
          <label {...style("form-field")}>
            {$t`Release date, if not the album's`}
            <ReleaseDateInput
              placeholder={track.albumReleaseDate
                ? formatReleaseDate(track.albumReleaseDate)
                : undefined}
              bind:value={releaseDate}
            />
          </label>
          <label {...style("form-field")}>
            {$t`Genre`}
            <input {...style("form-control")} maxlength="256" bind:value={genre} />
          </label>
          <label {...style("form-field")}>
            {$t`BPM`}
            <input
              {...style("form-control")}
              type="number"
              min="0.01"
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
            maxlength="20000"
            rows="3"
            disabled={!textLoaded}
            bind:value={comment}></textarea>
        </label>
        <label {...style("form-field")}>
          {$t`Lyrics`}
          <textarea
            {...style("form-control")}
            maxlength="200000"
            rows="5"
            disabled={!textLoaded}
            bind:value={lyrics}></textarea>
        </label>
      </fieldset>
      <dl {...style("definition-list")}>
        <div {...style("definition-row")}>
          <dt {...style("definition-term")}>
            {$t`Artist`}
          </dt>
          <dd {...style("select-text definition-value")}>
            {track.artist}
          </dd>
        </div>
        <div {...style("definition-row")}>
          <dt {...style("definition-term")}>
            {$t`Album`}
          </dt>
          <dd {...style("select-text definition-value")}>
            {track.album}
          </dd>
        </div>
        <div {...style("definition-row")}>
          <dt {...style("definition-term")}>
            {$t`Duration`}
          </dt>
          <dd {...style("tabular-nums select-text definition-value")}>
            {formatDuration(track.duration)}
          </dd>
        </div>
        <div {...style("definition-row")}>
          <dt {...style("definition-term")}>
            {$t`Source`}
          </dt>
          <dd {...style("select-text definition-value")}>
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
              {#if track.sourceFile.downloadPath}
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
      </dl>
      <h3 {...style("mt-3 text-sm")}>
        {$t`Available versions (${app.formatCount(track.variants?.length ?? 0)})`}
      </h3>
      <div {...style("grid mt-4 grid-cols-2 gap-2 max-sm:grid-cols-1")}>
        {#each track.variants ?? [] as variant}
          <article {...style("grid min-w-0 p-3 gap-1 bg-raised rounded-ui-sm border border-line")}>
            <span {...style("flex items-center justify-between gap-2")}>
              <strong>
                {variant.label}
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
          <button {...style("button-primary")} type="submit" disabled={saving}>
            {saving ? $t`Saving…` : $t`Save`}
          </button>
        {/if}
      </div>
    </form>
  </ModalDialog>
{/if}

{#if opened === "playlist"}
  <ModalDialog bind:element={playlistDialog} labelledby={`track-playlist-title-${instanceId}`}>
    <div {...style("modal-form")}>
      <h2 id={`track-playlist-title-${instanceId}`}>
        {$t`Add to playlist`}
      </h2>
      <p {...style("text-muted leading-relaxed")}>
        {$t`Choose a playlist for this track.`}
      </p>
      <div {...style("grid gap-1")}>
        {#each otherPlaylists as playlist}
          <button
            {...style("action-menu-item")}
            type="button"
            disabled={busy}
            onclick={() => {
              void addToPlaylist(playlist.id);
            }}
          >
            <span {...style("icon-lucide--list-plus")}></span>
            <span {...style("truncate")}>
              {playlist.title}
            </span>
          </button>
        {/each}
      </div>
      <div {...style("modal-actions")}>
        <button
          {...style("button-secondary")}
          type="button"
          onclick={() => {
            playlistDialog?.close();
          }}
        >
          {$t`Cancel`}
        </button>
      </div>
    </div>
  </ModalDialog>
{/if}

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
        <span {...style("section-eyebrow")}>
          {$t`Album`}
        </span>
        <strong>
          {album?.title ?? track.album}
        </strong>
      </section>
      <section {...style("action-details-card")}>
        <h3 {...style("text-sm font-semibold")}>
          {$t`Track`}
        </h3>
        <p {...style("text-sm text-muted")}>
          {track.title}
        </p>
      </section>
    {/snippet}
  </DestructiveConfirmDialog>
{/if}
