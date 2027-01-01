<script lang="ts">
  import { afterNavigate, goto } from "$app/navigation";
  import { page } from "$app/state";
  import type { Collection } from "@streamist/client";
  import type { LibrarySearchKind } from "@streamist/core/library";
  import { Trans, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { tick, untrack } from "svelte";
  import type { Attachment } from "svelte/attachments";

  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import {
    clearSearches,
    rememberSearch,
    removeSearch,
    searchHistory,
    searchKey,
  } from "#lib/library/history.ts";
  import RecentSearches from "#lib/library/RecentSearches.svelte";
  import TrackList from "#lib/library/TrackList.svelte";
  import { useSearch } from "#lib/library/use-search.svelte.ts";
  import { shown } from "#lib/loading/load.ts";
  import LoadState from "#lib/loading/LoadState.svelte";
  import { focusSearchField } from "#lib/search/search-field.ts";
  import PageHeaderSource from "#lib/shell/PageHeaderSource.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import { watchStorage } from "#lib/storage-sync.ts";
  import { enterList } from "#lib/ui/arrow-focus.ts";
  import { MAX_COLUMNS } from "#lib/ui/virtual/first-draw.ts";

  /** Debounce delay (ms) after typing before querying the server. */
  const SEARCH_PAUSE_MS = 150;

  const KINDS = ["album", "artist", "playlist", "track"] as const satisfies LibrarySearchKind[];

  /** Media query for touch devices where focusing an input opens an on-screen keyboard. */
  const TOUCH = style.media("touch");

  const app = useApp();
  const client = app.client;

  let query = $state(keptUrl().searchParams.get("q") ?? app.lastSearch);
  let chosenKind = $state(kindIn(keptUrl()));
  let searches = $state<string[]>([]);
  let container = $state<HTMLElement>();
  let field = $state<HTMLInputElement>();

  /** Debounced search query string. */
  let sought = $state(untrack(() => query));

  $effect(() => {
    const current = query;
    const timer = setTimeout(
      () => {
        sought = current;
      },
      current === untrack(() => sought) ? 0 : SEARCH_PAUSE_MS,
    );
    return () => {
      clearTimeout(timer);
    };
  });

  const found = useSearch(
    app.library,
    () => sought,
    () => chosenKind,
  );
  const results = $derived(query.trim() ? shown(found.state) : null);

  /** Whether the results shown are still those of an earlier search. */
  const searching = $derived(
    results !== null && (query !== sought || found.state.status === "partial"),
  );

  /** Names the search whose results are shown, which may still be the previous one while typing. */
  const headerTitle = $derived(results ? $t`Results for “${results.query}”` : $t`Search`);

  const kindLabels: Record<LibrarySearchKind, string> = $derived({
    album: $t`Albums`,
    artist: $t`Artists`,
    playlist: $t`Playlists`,
    track: $t`Tracks`,
  });
  const foundKinds = $derived(KINDS.filter((item) => results && results.counts[item] > 0));
  /** Active result kind filter, cleared when the current query has no matches of that kind. */
  const kind = $derived(foundKinds.find((item) => item === chosenKind) ?? null);
  const total = $derived(foundKinds.reduce((sum, item) => sum + results!.counts[item], 0));
  /** Search results for the selected kind, padded with placeholders to the known count while loading. */
  const collections = $derived.by((): readonly (Collection | undefined)[] => {
    if (!results || kind === "track") {
      return [];
    }
    if (found.state.status === "ready") {
      return results.collections;
    }
    const { counts } = results;
    const known = results.collections.filter((item) => item && (!kind || item.kind === kind));
    const length = kind ? counts[kind] : counts.album + counts.artist + counts.playlist;
    return Array.from({ length }, (_, index) => known[index]);
  });
  const tracks = $derived(results && (!kind || kind === "track") ? results.tracks : []);

  /** Current URL including shallow-routing updates, since `page.url` retains the pre-shallow URL on back navigation. */
  function keptUrl() {
    return page.shallow?.url ?? page.url;
  }

  function kindIn(url: { searchParams: Pick<URLSearchParams, "get"> }): LibrarySearchKind | null {
    const value = url.searchParams.get("kind");
    return KINDS.find((item) => item === value) ?? null;
  }

  /** Tracks whether navigation arrived from another app route, for browsers without `navigation.canGoBack`. */
  let cameFromApp = false;

  // Tag links pass `?q=` even when already on this page; links without `?q=` (such as main
  // navigation) restore the last search query.
  afterNavigate(async ({ from, shallow, type }) => {
    // Ignore shallow `goto` updates triggered by syncing the query to the URL below.
    if (shallow && type === "goto") {
      return;
    }
    cameFromApp ||= from !== null;
    const url = keptUrl();
    const asked = url.searchParams.get("q");
    query = asked ?? app.lastSearch;
    chosenKind = kindIn(url);
    // Focus the search input when navigating via a link without `?q=`, except on touch devices where it opens an on-screen keyboard.
    if (type === "link" && asked === null && !matchMedia(TOUCH).matches) {
      await tick();
      if (field) {
        focusSearchField(field);
      }
    }
  });

  // Sync query and kind filter to the URL so reloading or navigating back restores them.
  $effect(() => {
    const current = query;
    const currentKind = current ? chosenKind : null;
    app.lastSearch = current;
    // Debounce URL updates because browsers rate-limit `history.replaceState`.
    const timer = setTimeout(() => {
      // Read `location.href` instead of `page.url`, which is not updated by shallow routing.
      const url = new URL(location.href);
      if ((url.searchParams.get("q") ?? "") === current && kindIn(url) === currentKind) {
        return;
      }
      for (const [name, value] of [
        ["q", current],
        ["kind", currentKind],
      ] as const) {
        if (value) {
          url.searchParams.set(name, value);
        } else {
          url.searchParams.delete(name);
        }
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

  function clearSearch() {
    query = "";
    chosenKind = null;
    field?.focus();
  }

  /**
   * Saves the query to search history when a result is opened, played, or activated, since
   * live results mean users rarely submit the form.
   */
  const rememberOnUse: Attachment<HTMLElement> = (element) => {
    const used = (event: Event) => {
      if (event.target instanceof Element && event.target.closest("a, button, [role=row]")) {
        commitSearch();
      }
    };
    // Shift+Enter plays a card without triggering a click event.
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" && event.shiftKey && !event.repeat) {
        used(event);
      }
    };
    element.addEventListener("click", used);
    element.addEventListener("keydown", keyDown);
    return () => {
      element.removeEventListener("click", used);
      element.removeEventListener("keydown", keyDown);
    };
  };

  /**
   * Handles Escape: clears the query if non-empty, otherwise navigates back. Takes precedence
   * over global Escape handlers, but yields to open dialogs, popovers, and the Now Playing sheet.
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
      // When focus is on document.body and the desktop player panel is open, let Escape close the panel.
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
    // Holding Escape clears the query without also triggering back navigation on key repeat.
    if (query) {
      clearSearch();
    } else if (!event.repeat) {
      history.back();
    }
  }

  /** Moves focus from the search input to the first result or recent search on ArrowDown. */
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

  // Sync search history updates made in other tabs.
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

<svelte:head>
  <title>{$t`Search`} · Streamist</title>
</svelte:head>

{#snippet loadingResults()}
  <p {...style("mt-5 text-muted")} role="status">
    {$t`Loading…`}
  </p>
  <div aria-busy="true">
    {#if chosenKind !== "track"}
      <section {...style("mt-10")}>
        <CollectionGrid
          collections={Array.from({ length: MAX_COLUMNS }, () => undefined)}
          {...chosenKind && { kind: chosenKind }}
          rows={1}
        />
      </section>
    {/if}
    {#if !chosenKind || chosenKind === "track"}
      <section {...style("mt-10")}>
        <TrackList tracks={Array.from({ length: 8 }, () => undefined)} />
      </section>
    {/if}
  </div>
{/snippet}

<div bind:this={container} {...style("page-container page-container-wide")} data-list-group>
  <!-- The field is part of the source, so the header names the search only once the field is out of view. -->
  <PageHeaderSource title={headerTitle}>
    <h1 {...style("mb-8 display-title")}>{$t`Search`}</h1>
    <form
      action={client.href("/search")}
      role="search"
      onsubmit={(event) => {
        // Results update live as the user types; the form action provides a no-JS server fallback.
        event.preventDefault();
        commitSearch();
      }}
    >
      <div {...style("flex items-center gap-2 border-line border-b-2 focus-within:border-accent")}>
        <label {...style("flex min-w-0 flex-1 items-center gap-3")}>
          <span {...style("icon-lucide--search flex-none text-xl")}></span>
          <input
            bind:this={field}
            {...style("h-16 w-full min-w-0 text-xl bg-transparent border-0 outline-0")}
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
        {#if query}
          <button
            {...style("button-icon")}
            type="button"
            aria-label={$t`Clear search`}
            onclick={clearSearch}
          >
            <span {...style("icon-lucide--x text-xl")}></span>
          </button>
        {/if}
      </div>
    </form>
  </PageHeaderSource>
  {#if query.trim()}
    <LoadState of={found} loading={loadingResults}>
      {#snippet children(answered)}
        <p {...style("mt-5 text-muted")}>
          <Trans>Results for “<strong>{answered.query}</strong>” ({app.formatCount(total)})</Trans>
        </p>
        {#if foundKinds.length > 1}
          <div {...style("flex mt-5 flex-wrap gap-2")} role="group" aria-label={$t`Result type`}>
            {#each [null, ...foundKinds] as item}
              <button
                {...style(
                  "[--button-gap:0.4rem] [--button-radius:9999px] [--button-size:2.25rem] button-secondary aria-pressed:text-canvas aria-pressed:bg-ink actionable:ah:aria-pressed:bg-ink/85",
                )}
                type="button"
                aria-pressed={kind === item}
                onclick={() => {
                  chosenKind = item;
                }}
              >
                {item ? kindLabels[item] : $t`All`}
                <span {...style("font-normal text-xs tabular-nums opacity-70")}>
                  {app.formatCount(item ? answered.counts[item] : total)}
                </span>
              </button>
            {/each}
          </div>
        {/if}
        <div
          {@attach rememberOnUse}
          {...style("transition-opacity data-[searching=true]:opacity-60")}
          data-searching={searching}
          aria-busy={searching}
        >
          {#if collections.length}
            <section {...style("mt-10")}>
              <header {...style("section-heading-row")}>
                <h2>
                  {kind ? kindLabels[kind] : $t`Collections`}
                </h2>
              </header>
              <CollectionGrid
                {collections}
                {...kind && kind !== "track" && { kind }}
                ondraw={(start, end) => {
                  // Do not report rendered ranges while switching kinds, as placeholder indices do not match the new list.
                  if (found.state.status === "ready") {
                    found.drawCollections(start, end);
                  }
                }}
              />
            </section>
          {/if}
          {#if tracks.length}
            <section {...style("mt-10")}>
              <header {...style("section-heading-row")}>
                <h2>
                  {$t`Tracks`}
                </h2>
              </header>
              <TrackList {tracks} queue="album" ondraw={found.drawTracks} />
            </section>
          {/if}
        </div>
        {#if total === 0}
          <div {...style("empty-state")}>
            <h2>
              {$t`Nothing found`}
            </h2>
            <p>
              {$t`Try a title, artist, or album name, or a tag such as tag:BGM.`}
            </p>
          </div>
        {/if}
      {/snippet}
    </LoadState>
  {:else if searches.length}
    <RecentSearches
      {searches}
      onchoose={(search, byKey) => {
        query = search;
        // Selecting a recent search unmounts the list, so restore focus to the input on keyboard selection.
        if (byKey) {
          field?.focus();
        }
      }}
      onremove={(search) => {
        if (app.user) {
          searches = removeSearch(client, search, app.user.id);
        }
      }}
      onclear={() => {
        if (app.user) {
          clearSearches(client, app.user.id);
        }
        searches = [];
      }}
      onempty={() => field?.focus()}
    />
  {:else}
    <div {...style("empty-state")}>
      <span {...style("icon-lucide--search m-auto text-3xl text-subtle")}></span>
      <h2 {...style("text-ink")}>
        {$t`Your library is close at hand.`}
      </h2>
      <p>
        {$t`Offline, this finds the music saved on this device.`}
      </p>
    </div>
  {/if}
</div>
