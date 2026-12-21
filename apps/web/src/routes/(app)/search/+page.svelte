<script lang="ts">
  import { afterNavigate, goto } from "$app/navigation";
  import { page } from "$app/state";
  import { matchesTagFilters, parseLibraryQuery, tagNameKey } from "@streamist/core";
  import { Trans, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getAppData } from "#lib/library/app-data.remote.ts";
  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import { creditSearchText } from "#lib/library/credits.ts";
  import {
    clearSearches,
    rememberSearch,
    removeSearch,
    searchHistory,
    searchKey,
  } from "#lib/library/history.ts";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { libraryOf } from "#lib/library/page-loads.ts";
  import TrackList from "#lib/library/TrackList.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import { watchStorage } from "#lib/storage-sync.ts";

  const app = useApp();
  const client = app.client;

  const data = $derived(await getAppData());

  // A large library does not come with the page: searching it waits for the app's own.
  const rendered = $derived(Boolean(data.librarySnapshot && !data.librarySnapshot.part));

  // Until the app has loaded its own library, search the snapshot the server rendered with, so
  // that the first render can search already, on the server too.
  const library = $derived(
    app.library.status === "ready" || !rendered ? app.library : libraryOf(data),
  );
  const libraryReady = $derived(app.library.status === "ready" || rendered);

  let query = $state(page.url.searchParams.get("q") ?? app.lastSearch);
  let history = $state<string[]>([]);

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

  const parsed = $derived(parseLibraryQuery(query));
  const normalized = $derived(parsed.text.toLowerCase());
  const filtered = $derived(parsed.includeTags.length > 0 || parsed.excludeTags.length > 0);
  const active = $derived(Boolean(normalized) || filtered);
  const tagKeys = (...groups: Array<readonly { name: string }[] | undefined>) =>
    new Set(groups.flatMap((tags) => (tags ?? []).map((tag) => tagNameKey(tag.name))));
  const tracks = $derived(
    active
      ? library.tracks.filter(
          (track) =>
            (!filtered || matchesTagFilters(parsed, tagKeys(track.tags, track.albumTags))) &&
            `${track.title} ${track.artist} ${track.album} ${creditSearchText(track.credits)}`
              .toLowerCase()
              .includes(normalized),
        )
      : [],
  );
  const collections = $derived(
    active
      ? library.collections.filter(
          (item) =>
            (!filtered ||
              (item.kind === "album" && matchesTagFilters(parsed, tagKeys(item.tags)))) &&
            `${item.title} ${item.artist ?? ""} ${item.year ?? ""} ${item.aliases?.join(" ") ?? ""} ${creditSearchText(item.credits)}`
              .toLowerCase()
              .includes(normalized),
        )
      : [],
  );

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
  <label {...style("flex items-center gap-3 border-line border-b-2 focus-within:border-accent")}>
    <span {...style("icon-lucide--search text-xl")}></span>
    <input
      {...style("h-16 w-full text-xl bg-transparent border-0 outline-0")}
      data-search-input
      disabled={!libraryReady}
      placeholder={$t`Artists, albums, tracks, or playlists`}
      bind:value={query}
      onkeydown={(event) => {
        if (event.key === "Enter") {
          commitSearch();
        }
      }}
    />
  </label>
  {#if !libraryReady && (app.library.status === "loading" || app.library.status === "idle")}
    <LibraryLoading />
  {:else if app.library.status === "error"}
    <div {...style("empty-state")}>
      <h2>
        {$t`Unable to load library`}
      </h2>
      <p>
        {$t`The requested page could not be loaded.`}
      </p>
    </div>
  {:else if active}
    <p {...style("mt-5 text-muted")}>
      <Trans>
        Results for “<strong>{query}</strong>” ({app.formatCount(
          tracks.length + collections.length,
        )})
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
