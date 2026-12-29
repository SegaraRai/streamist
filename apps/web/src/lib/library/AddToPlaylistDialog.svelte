<script lang="ts">
  import type { Collection } from "@streamist/client";
  import { TEXT_MAX_LENGTH } from "@streamist/core/text";
  import { Trans, msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { errorMessage } from "#lib/i18n.ts";
  import { collectionOptions } from "#lib/library/collection-options.svelte.ts";
  import { collectionDetail } from "#lib/library/library-query.ts";
  import { useKept } from "#lib/loading/answers.svelte.ts";
  import { fresh, isReading } from "#lib/loading/load.ts";
  import { Task } from "#lib/loading/task.svelte.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Combobox from "#lib/ui/Combobox.svelte";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";
  import ModalHeader from "#lib/ui/ModalHeader.svelte";

  const PREVIEW = 8;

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

  const app = useApp();

  const listed = useKept(() => (open && collection ? app.library.playedTracks(collection) : null));

  let element = $state<HTMLDialogElement>();
  /** Incremented on each open to remount the combobox and clear its previous input. */
  let opening = $state(0);

  // Reset dialog state each time it opens.
  $effect(() => {
    if (open && element && !element.open) {
      opening += 1;
      target = null;
      adding.error = null;
      element.addEventListener(
        "close",
        () => {
          open = false;
        },
        {
          once: true,
        },
      );
      element.showModal();
    }
  });

  /** Selected existing playlist ID, or title for a new playlist to create. */
  let target = $state<{ playlistId: string } | { title: string } | null>(null);

  const adding = new Task();

  /** The tracks to add; null while those of the collection are on their way. */
  const added = $derived(
    collection ? (fresh(listed.state)?.map((track) => track.id) ?? null) : trackIds,
  );
  const addedCount = $derived(
    added?.length ?? collection?.trackCount ?? collection?.trackIds.length ?? 0,
  );
  const problem = $derived(
    adding.error ??
      (listed.state.status === "failed"
        ? errorMessage(listed.state.error, msg`Could not add the tracks to the playlist`)
        : null),
  );

  const playlists = collectionOptions(app.library, {
    kind: () => "playlist",
    exclude: () => collection?.id,
    detail: ({ trackCount, trackIds: ids }) =>
      $plural(trackCount ?? ids?.length ?? 0, { one: "# track", other: "# tracks" }),
  });

  /** The chosen playlist with its tracks. A preview, which adding does not need. */
  const chosenId = $derived(target && "playlistId" in target ? target.playlistId : null);
  const chosen = useKept(() =>
    chosenId === null ? null : app.library.view(`collection:${chosenId}`),
  );
  const detail = $derived(
    chosen.state.status === "ready" && chosenId !== null
      ? collectionDetail(chosen.state.value, chosenId)
      : null,
  );
  const playlist = $derived(detail?.collection);
  const tracks = $derived(detail?.tracks ?? []);
  const already = $derived.by(() => {
    const held = new Set(playlist?.trackIds);
    return added?.filter((trackId) => held.has(trackId)).length ?? 0;
  });

  async function add() {
    if (!target || !added) {
      return;
    }
    const chosenTarget = target;
    const tracksToAdd = added;
    const done = await adding.run(
      async () => {
        if ("playlistId" in chosenTarget) {
          await app.library.addTracksToPlaylist(chosenTarget.playlistId, tracksToAdd);
        } else {
          await app.library.createPlaylist(chosenTarget.title, tracksToAdd);
        }
      },
      msg`Could not add the tracks to the playlist`,
    );
    if (done) {
      element?.close();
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
      {:else if target && !detail && isReading(chosen.state)}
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
        <button
          {...style("button-primary")}
          type="submit"
          disabled={!target || !added || adding.running}
        >
          {target && "title" in target ? $t`Create and add` : $t`Add`}
        </button>
      </div>
    </form>
  </ModalDialog>
{/if}
