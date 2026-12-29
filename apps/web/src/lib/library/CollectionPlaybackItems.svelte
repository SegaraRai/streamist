<script lang="ts">
  import type { Collection } from "@streamist/client";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { errorMessage } from "#lib/i18n.ts";
  import { fresh } from "#lib/loading/load.ts";
  import { useLoaded } from "#lib/loading/loaded.svelte.ts";
  import OfflineMenuItems from "#lib/offline/OfflineMenuItems.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import ActionSubmenu from "#lib/ui/ActionSubmenu.svelte";

  import RecentPlaylists from "./RecentPlaylists.svelte";

  const app = useApp();

  let {
    collection,
    menuId,
    onotherplaylists,
  }: {
    collection: Collection;
    menuId: string;
    /** Callback to open the playlist picker dialog for playlists omitted from the submenu. */
    onotherplaylists: () => void;
  } = $props();

  const source = $derived({
    kind: collection.kind,
    id: collection.id,
  });
  /** Whether there is something to play, though perhaps not on this device. */
  const playable = $derived(app.library.isPlayable(collection));

  const list = () => app.library.tracksToPlay(collection);
  const listed = useLoaded(
    () => (app.offline.available ? collection.id : null),
    list,
    () => app.library.version,
  );

  async function enqueue(next: boolean) {
    try {
      app.player.enqueue(await list(), next);
    } catch (cause) {
      app.error = errorMessage(cause, msg`Could not add the tracks to the queue`);
    }
  }

  async function addToPlaylist(playlistId: string) {
    try {
      await app.library.addTracksToPlaylist(
        playlistId,
        (await list()).map(({ id }) => id),
      );
    } catch (cause) {
      app.error = errorMessage(cause, msg`Could not add the tracks to the playlist`);
    }
  }
</script>

<button
  {...style("action-menu-item")}
  type="button"
  aria-keyshortcuts="p"
  disabled={!playable}
  onclick={() => {
    void app.player.playListed(list(), source);
  }}
>
  <span {...style("icon-lucide--play")}></span>
  {$t`Play`}
</button>
<button
  {...style("action-menu-item")}
  type="button"
  aria-keyshortcuts="s"
  disabled={!playable}
  onclick={() => {
    void app.player.playListed(list(), source, {
      shuffled: true,
    });
  }}
>
  <span {...style("icon-lucide--shuffle")}></span>
  {$t`Shuffle play`}
</button>
<button
  {...style("action-menu-item")}
  type="button"
  aria-keyshortcuts="n"
  disabled={!playable}
  onclick={() => {
    void enqueue(true);
  }}
>
  <span {...style("icon-lucide--step-forward")}></span>
  {$t`Play next`}
</button>
<button
  {...style("action-menu-item")}
  type="button"
  aria-keyshortcuts="q"
  disabled={!playable}
  onclick={() => {
    void enqueue(false);
  }}
>
  <span {...style("icon-lucide--list-end")}></span>
  {$t`Add to queue`}
</button>
{#if app.canEditLibrary}
  <ActionSubmenu
    id={`${menuId}-playlist`}
    label={$t`Add to playlist`}
    shortcut="l"
    icon={style("icon-lucide--list-plus")}
    disabled={!playable}
  >
    <RecentPlaylists
      exclude={collection.id}
      onselect={(playlistId) => {
        void addToPlaylist(playlistId);
      }}
      onother={onotherplaylists}
    />
  </ActionSubmenu>
{/if}
{#if app.offline.available}
  <div {...style("action-menu-divider")} role="separator"></div>
  <OfflineMenuItems ids={fresh(listed.state)?.map(({ id }) => id) ?? null} />
{/if}
