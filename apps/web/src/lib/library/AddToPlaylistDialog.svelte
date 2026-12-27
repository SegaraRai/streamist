<script lang="ts">
  import { TEXT_MAX_LENGTH } from "@streamist/core/text";
  import { Trans, msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { errorMessage, type UiMessage } from "#lib/i18n.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Combobox, { type ComboboxOption } from "#lib/ui/Combobox.svelte";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";
  import ModalHeader from "#lib/ui/ModalHeader.svelte";

  const app = useApp();

  let {
    open = $bindable(false),
    id,
    trackIds,
    excludePlaylistId,
  }: {
    /** Whether the dialog is open; mounts when true and unmounts when closed. */
    open?: boolean;
    id: string;
    /** Track IDs to add, in order. */
    trackIds: readonly string[];
    /** Optional playlist ID to omit from choices (e.g. the source playlist). */
    excludePlaylistId?: string | undefined;
  } = $props();

  const PREVIEW = 8;

  let element = $state<HTMLDialogElement>();
  /** Incremented on each open to remount the combobox and clear its previous input. */
  let opening = $state(0);

  // Reset dialog state each time it opens.
  $effect(() => {
    if (open && element && !element.open) {
      opening += 1;
      target = null;
      error = null;
      element.addEventListener(
        "close",
        () => {
          open = false;
        },
        { once: true },
      );
      element.showModal();
    }
  });

  /** Selected existing playlist ID, or title for a new playlist to create. */
  let target = $state<{ playlistId: string } | { title: string } | null>(null);
  let busy = $state(false);
  let error = $state<UiMessage | null>(null);

  // Sort most recently modified playlists first, matching the context menu.
  const options = $derived<ComboboxOption[]>(
    app.library
      .recentPlaylists(Infinity)
      .filter((playlist) => playlist.id !== excludePlaylistId)
      .map((playlist) => {
        const count = app.library.collections.find((collection) => collection.id === playlist.id)
          ?.trackIds.length;
        return {
          id: playlist.id,
          label: playlist.title,
          detail:
            count === undefined
              ? undefined
              : $t(msg`${plural(count, { one: "# track", other: "# tracks" })}`),
        };
      }),
  );
  const targetPlaylistId = $derived(target && "playlistId" in target ? target.playlistId : null);
  const playlist = $derived(
    targetPlaylistId === null
      ? undefined
      : app.library.collections.find((collection) => collection.id === targetPlaylistId),
  );
  const tracks = $derived(playlist ? app.library.tracksFor(playlist.trackIds) : []);
  const already = $derived(
    playlist ? trackIds.filter((trackId) => playlist.trackIds.includes(trackId)).length : 0,
  );

  async function add() {
    if (!target) {
      return;
    }
    busy = true;
    error = null;
    try {
      if ("playlistId" in target) {
        await app.library.addTracksToPlaylist(target.playlistId, trackIds);
      } else {
        await app.library.createPlaylist(target.title, trackIds);
      }
      element?.close();
    } catch (cause) {
      error = errorMessage(cause, msg`Could not add the tracks to the playlist`);
    } finally {
      busy = false;
    }
  }
</script>

{#if open}
  <ModalDialog bind:element labelledby={`${id}-title`}>
    <form
      {...style("modal-form")}
      onsubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <ModalHeader id={`${id}-title`}>
        {$t`Add to playlist`}
      </ModalHeader>
      <p {...style("text-muted leading-relaxed")}>
        {$plural(trackIds.length, {
          one: "Find a playlist for this track, or type a new name to create one.",
          other: "Find a playlist for these # tracks, or type a new name to create one.",
        })}
      </p>
      {#key opening}
        <Combobox
          id={`${id}-playlist`}
          label={$t`Playlist`}
          placeholder={$t`Search playlists`}
          maxlength={TEXT_MAX_LENGTH}
          {options}
          selected={target && "playlistId" in target ? target.playlistId : null}
          onselect={(option) => {
            target = {
              playlistId: option.id,
            };
          }}
          oncreate={(title) => {
            target = {
              title,
            };
          }}
        />
      {/key}
      {#if target && "title" in target}
        <p {...style("flex items-center gap-2 text-sm")}>
          <span {...style("icon-lucide--list-plus text-accent-text")} aria-hidden="true"></span>
          <Trans>
            A new playlist, <strong>{target.title}</strong>, will hold these tracks.
          </Trans>
        </p>
      {:else if playlist}
        <section {...style("grid gap-2")} aria-label={$t`Tracks in ${playlist.title}`}>
          <p {...style("text-sm text-muted")}>
            {$plural(tracks.length, { one: "# track", other: "# tracks" })}
            {#if already}
              ·
              {$plural(already, {
                one: "# of these is already in it",
                other: "# of these are already in it",
              })}
            {/if}
          </p>
          {#if tracks.length}
            <ol {...style("grid gap-1 list-none text-sm")}>
              {#each tracks.slice(0, PREVIEW) as track, index (index)}
                <li {...style("flex min-w-0 gap-2")}>
                  <span {...style("w-5 flex-none text-right text-muted tabular-nums")}>
                    {index + 1}
                  </span>
                  <span {...style("truncate")}>
                    {track.title}
                  </span>
                  <span {...style("truncate max-w-[40%] flex-none text-muted")}>
                    {track.artist}
                  </span>
                </li>
              {/each}
            </ol>
            {#if tracks.length > PREVIEW}
              <p {...style("text-xs text-muted")}>
                {$plural(tracks.length - PREVIEW, { one: "and # more", other: "and # more" })}
              </p>
            {/if}
          {/if}
        </section>
      {/if}
      {#if error}
        <p {...style("text-sm text-danger")} role="alert">
          {typeof error === "string" ? error : $t(error)}
        </p>
      {/if}
      <div {...style("modal-actions")}>
        <button
          {...style("button-secondary")}
          type="button"
          onclick={() => {
            element?.close();
          }}
        >
          {$t`Cancel`}
        </button>
        <button {...style("button-primary")} type="submit" disabled={!target || busy}>
          {target && "title" in target ? $t`Create and add` : $t`Add`}
        </button>
      </div>
    </form>
  </ModalDialog>
{/if}
