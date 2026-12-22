<script lang="ts">
  import { afterNavigate, goto } from "$app/navigation";
  import { page } from "$app/state";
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

  const app = useApp();
  const client = app.client;

  let query = $state(page.url.searchParams.get("q") ?? app.lastSearch);
  let history = $state<string[]>([]);

  const results = $derived(searchPageData(app.library.contents, query));

  // A tag link opens this page with `?q=`, also when it is already open; a link without one, such
  // as the navigation's, comes back to what was searched last.
  afterNavigate(() => {
    query = page.url.searchParams.get("q") ?? app.lastSearch;
  });

  // The address keeps the query too, so that going back to this page or reloading it finds it.
  $effect(() => {
    const current = query;
    app.lastSearch = current;
    // Waits for a pause in typing: browsers limit how often a page may replace its address.
    const timer = setTimeout(() => {
      const url = new URL(page.url.href);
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
      history = rememberSearch(client, query, app.user.id);
    }
  }

  // What was searched in another tab joins the history here too.
  $effect(() => {
    const userId = app.user?.id;
    if (!userId) {
      history = [];
      return;
    }
    history = searchHistory(client, userId);
    return watchStorage(searchKey(client, userId), () => {
      history = searchHistory(client, userId);
    });
  });
</script>

<svelte:head><title>{$t`Search`} · Streamist</title></svelte:head>

<div {...style("page-container page-container-wide")}>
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
        {...style("h-16 w-full text-xl bg-transparent border-0 outline-0")}
        name="q"
        autocomplete="off"
        enterkeyhint="search"
        placeholder={$t`Artists, albums, tracks, or playlists`}
        data-search-input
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
      {#if history.length}
        <div
          {...style("flex mt-4 flex-wrap justify-center gap-2")}
          aria-label={$t`Recent searches`}
        >
          {#each history as item}
            <span>
              <button
                {...style("px-3 py-2 bg-raised rounded-full")}
                type="button"
                onclick={() => {
                  query = item;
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
                    history = removeSearch(client, item, app.user.id);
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
              history = [];
            }}
          >
            {$t`Clear history`}
          </button>
        </div>
      {/if}
    </div>
  {/if}
</div>
