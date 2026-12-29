<script lang="ts">
  import type { Collection } from "@streamist/client";
  import { TEXT_MAX_LENGTH } from "@streamist/core/text";
  import { Trans, msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useAnswer } from "#lib/answer.svelte.ts";
  import { errorMessage, type UiMessage } from "#lib/i18n.ts";
  import { collectionOptions } from "#lib/library/collection-options.svelte.ts";
  import { collectionDetail } from "#lib/library/library-query.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Combobox from "#lib/ui/Combobox.svelte";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";
  import ModalHeader from "#lib/ui/ModalHeader.svelte";

  const app = useApp();

  let {
    open = $bindable(false),
    id,
    trackIds,
    collection,
  }: {
    /** Whether the dialog is open; mounts when true and unmounts when closed. */
    open?: boolean;
    id: string;
    /** Track IDs to add, in order. */
    trackIds?: readonly string[];
    /** Adds the tracks of this collection instead. */
    collection?: Collection;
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

  const listed = useAnswer(
    () => (open && collection ? collection.id : null),
    () => app.library.tracksToPlay(collection!),
  );
  /** The tracks to add; null while those of the collection are on their way. */
  const added = $derived(collection ? (listed.value?.map((track) => track.id) ?? null) : trackIds);
  const addedCount = $derived(
    added?.length ?? collection?.trackCount ?? collection?.trackIds.length ?? 0,
  );
  const problem = $derived(
    error ??
      (listed.failure
        ? errorMessage(listed.failure, msg`Could not add the tracks to the playlist`)
        : null),
  );

  const playlists = collectionOptions(app.library, {
    kind: () => "playlist",
    exclude: () => collection?.id,
    detail: ({ trackCount, trackIds: ids }) =>
      $plural(trackCount ?? ids?.length ?? 0, { one: "# track", other: "# tracks" }),
  });

  /** The chosen playlist with its tracks. A preview, which adding does not need. */
  const chosen = useAnswer(
    () => (target && "playlistId" in target ? target.playlistId : null),
    async (playlistId) =>
      collectionDetail(await app.library.collectionContents(playlistId), playlistId),
  );
  const playlist = $derived(chosen.value?.collection);
  const tracks = $derived(chosen.value?.tracks ?? []);
  const already = $derived.by(() => {
    const held = new Set(playlist?.trackIds);
    return added?.filter((trackId) => held.has(trackId)).length ?? 0;
  });

  async function add() {
    if (!target || !added) {
      return;
    }
    busy = true;
    error = null;
    try {
      if ("playlistId" in target) {
        await app.library.addTracksToPlaylist(target.playlistId, added);
      } else {
        await app.library.createPlaylist(target.title, added);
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
        {$plural(addedCount, {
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
          options={playlists.options}
          search={playlists.search}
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
      {:else if target && !playlist && !chosen.failure}
        <p {...style("text-sm text-muted")} role="status">
          {$t`Loading…`}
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
      {#if problem}
        <p {...style("text-sm text-danger")} role="alert">
          {typeof problem === "string" ? problem : $t(problem)}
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
        <button {...style("button-primary")} type="submit" disabled={!target || !added || busy}>
          {target && "title" in target ? $t`Create and add` : $t`Add`}
        </button>
      </div>
    </form>
  </ModalDialog>
{/if}
