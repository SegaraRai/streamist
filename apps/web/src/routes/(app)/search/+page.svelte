<script lang="ts">
  import { afterNavigate, goto } from "$app/navigation";
  import { page } from "$app/state";
  import { searchReadings } from "@streamist/core";
  import { Trans, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import {
    clearSearches,
    rememberSearch,
    removeSearch,
    searchHistory,
    searchKey,
  } from "#lib/library/history.ts";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { searchPageData } from "#lib/library/page-loads.ts";
  import TrackList from "#lib/library/TrackList.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import { watchStorage } from "#lib/storage-sync.ts";
  import { arrowItem, enterList, onListEntry, passToNeighbour } from "#lib/ui/arrow-focus.ts";

  const app = useApp();
  const client = app.client;

  let query = $state(page.url.searchParams.get("q") ?? app.lastSearch);
  let searches = $state<string[]>([]);
  let container = $state<HTMLElement>();
  let field = $state<HTMLInputElement>();
  let recent = $state<HTMLElement>();

  const results = $derived(searchPageData(app.library.contents, query, searchReadings));

  /** Whether another page of the app led here, for browsers that do not tell what is behind. */
  let cameFromApp = false;

  // A tag link opens this page with `?q=`, also when it is already open; a link without one, such
  // as the navigation's, comes back to what was searched last.
  afterNavigate(({ from, shallow }) => {
    // Keeping the query in the address, as below, is one too, and `page.url` still has the old one.
    if (shallow) {
      return;
    }
    cameFromApp ||= from !== null;
    query = page.url.searchParams.get("q") ?? app.lastSearch;
  });

  // The address keeps the query too, so that going back to this page or reloading it finds it.
  $effect(() => {
    const current = query;
    app.lastSearch = current;
    // Waits for a pause in typing: browsers limit how often a page may replace its address.
    const timer = setTimeout(() => {
      // Not `page.url`, which a shallow change of the address leaves as it was.
      const url = new URL(location.href);
      if ((url.searchParams.get("q") ?? "") === current) {
        return;
      }
      if (current) {
        url.searchParams.set("q", current);
      } else {
        url.searchParams.delete("q");
      }
      goto(url, {
        state: page.state,
        shallow: true,
        replace: true,
      });
    }, 300);
    return () => {
      clearTimeout(timer);
    };
  });

  function commitSearch() {
    if (app.user) {
      searches = rememberSearch(client, query, app.user.id);
    }
  }

  /**
   * Escape clears the search, and with nothing to clear goes back to the page before. It comes
   * before what else Escape closes beside the page, but after a menu or dialog on it.
   */
  function escape(event: KeyboardEvent) {
    const { target } = event;
    if (
      event.key !== "Escape" ||
      event.isComposing ||
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      page.state.nowPlayingSheet ||
      !(target instanceof Element) ||
      // With the focus nowhere, an open panel is what Escape closes.
      !(target === document.body
        ? app.player.presentation.mode !== "desktop-panel"
        : container?.contains(target)) ||
      document.querySelector('dialog[open], :popover-open:not([popover="manual"])')
    ) {
      return;
    }
    if (!query && !(window.navigation?.canGoBack ?? cameFromApp)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    // Holding the key clears, but does not leave the page as well.
    if (query) {
      query = "";
      field?.focus();
    } else if (!event.repeat) {
      history.back();
    }
  }

  /** Down from the field goes to the first result, or to the recent searches. */
  function fieldKeyDown(event: KeyboardEvent) {
    if (
      event.key !== "ArrowDown" ||
      event.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    const first = container?.querySelector("[data-list]");
    if (first) {
      event.preventDefault();
      enterList(first, event.key);
    }
  }

  /** Left and right walk the recent searches, which lie side by side, and up leaves them. */
  function searchesKeyDown(event: KeyboardEvent & { currentTarget: HTMLElement }) {
    const button = arrowItem(event, "button");
    const list = event.currentTarget;
    if (!button || !event.key.startsWith("Arrow")) {
      return;
    }
    event.preventDefault();
    if (event.key === "ArrowUp") {
      passToNeighbour(event, list, button);
    } else if (event.key !== "ArrowDown") {
      const buttons = [...list.querySelectorAll("button")];
      const step = event.key === "ArrowRight" ? 1 : -1;
      buttons.at(Math.max(0, buttons.indexOf(button as HTMLButtonElement) + step))?.focus();
    }
  }

  // What was searched in another tab joins the history here too.
  $effect(() => {
    const userId = app.user?.id;
    if (!userId) {
      searches = [];
      return;
    }
    searches = searchHistory(client, userId);
    return watchStorage(searchKey(client, userId), () => {
      searches = searchHistory(client, userId);
    });
  });
</script>

<svelte:window onkeydowncapture={escape} />

<svelte:head><title>{$t`Search`} · Streamist</title></svelte:head>

<div bind:this={container} {...style("page-container page-container-wide")} data-list-group>
  <PageIntro title={$t`Search`} />
  <form
    action={client.href("/search")}
    role="search"
    onsubmit={(event) => {
      // The results follow what is typed; without scripts, the server answers the form.
      event.preventDefault();
      commitSearch();
    }}
  >
    <label {...style("flex items-center gap-3 border-line border-b-2 focus-within:border-accent")}>
      <span {...style("icon-lucide--search text-xl")}></span>
      <input
        bind:this={field}
        {...style("h-16 w-full text-xl bg-transparent border-0 outline-0")}
        name="q"
        autocomplete="off"
        enterkeyhint="search"
        placeholder={$t`Artists, albums, tracks, or playlists`}
        data-list-field
        data-search-input
        onkeydown={fieldKeyDown}
        bind:value={query}
      />
    </label>
  </form>
  {#if results?.pending && app.library.status === "error"}
    <div {...style("empty-state")}>
      <h2>
        {$t`Unable to load library`}
      </h2>
      <p>
        {$t`The requested page could not be loaded.`}
      </p>
    </div>
  {:else if results?.pending}
    <LibraryLoading />
  {:else if results}
    {const { collections, tracks, total } = $derived(results)}
    <p {...style("mt-5 text-muted")}>
      <Trans>
        Results for “<strong>{query}</strong>” ({app.formatCount(total)})
      </Trans>
    </p>
    {#if collections.length}
      <section {...style("mt-15")}>
        <header {...style("section-heading-row")}>
          <h2>
            {$t`Collections`}
          </h2>
        </header>
        <CollectionGrid {collections} />
      </section>
    {/if}
    {#if tracks.length}
      <section {...style("mt-15")}>
        <header {...style("section-heading-row")}>
          <h2>
            {$t`Tracks`}
          </h2>
        </header>
        <TrackList {tracks} />
      </section>
    {/if}
    {#if !tracks.length && !collections.length}
      <div {...style("empty-state")}>
        <h2>
          {$t`Nothing found`}
        </h2>
        <p>
          {$t`Try a title, artist, or album name, or a tag such as tag:BGM.`}
        </p>
      </div>
    {/if}
  {:else}
    <div {...style("empty-state")}>
      <span {...style("icon-lucide--search m-auto text-3xl text-subtle")}></span>
      <h2 {...style("text-ink")}>
        {$t`Your library is close at hand.`}
      </h2>
      <p>
        {$t`Search across locally cached music, even when you are offline.`}
      </p>
      {#if searches.length}
        <div
          {@attach onListEntry(() => {
            recent?.querySelector("button")?.focus();
          })}
          bind:this={recent}
          {...style("flex mt-4 flex-wrap justify-center gap-2")}
          role="group"
          aria-label={$t`Recent searches`}
          data-list="searches"
          onkeydown={searchesKeyDown}
        >
          {#each searches as item}
            <span>
              <button
                {...style("px-3 py-2 bg-raised rounded-full")}
                type="button"
                onclick={(event) => {
                  query = item;
                  // Chosen with a key, the focus goes back to the field, as the button goes away.
                  if (event.detail === 0) {
                    field?.focus();
                  }
                }}
              >
                {item}
              </button>
              <button
                {...style("button-icon")}
                type="button"
                aria-label={$t`Remove ${item}`}
                onclick={() => {
                  if (app.user) {
                    searches = removeSearch(client, item, app.user.id);
                  }
                }}
              >
                <span {...style("icon-lucide--x")}></span>
              </button>
            </span>
          {/each}
          <button
            {...style("button-secondary")}
            type="button"
            onclick={() => {
              if (app.user) {
                clearSearches(client, app.user.id);
              }
              searches = [];
            }}
          >
            {$t`Clear history`}
          </button>
        </div>
      {/if}
    </div>
  {/if}
</div>
