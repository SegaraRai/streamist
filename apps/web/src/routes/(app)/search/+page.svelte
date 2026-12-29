<script lang="ts">
  import { afterNavigate, goto } from "$app/navigation";
  import { page } from "$app/state";
  import type { Collection, Track } from "@streamist/client";
  import type { LibrarySearchKind } from "@streamist/core/library";
  import { searchReadings } from "@streamist/core/search";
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
  import { searchPageData } from "#lib/library/page-loads.ts";
  import RecentSearches from "#lib/library/RecentSearches.svelte";
  import TrackList from "#lib/library/TrackList.svelte";
  import { watchLibrary } from "#lib/library/watch-library.svelte.ts";
  import { shown, type Load, type Loadable } from "#lib/loading/load.ts";
  import LoadState from "#lib/loading/LoadState.svelte";
  import { focusSearchField } from "#lib/search/search-field.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import { watchStorage } from "#lib/storage-sync.ts";
  import { enterList } from "#lib/ui/arrow-focus.ts";
  import { MAX_COLUMNS } from "#lib/ui/virtual/first-draw.ts";

  /** How long typing rests before the server is asked. */
  const SEARCH_PAUSE_MS = 150;

  const KINDS = ["album", "artist", "playlist", "track"] as const satisfies LibrarySearchKind[];

  /** Media query for touch devices where focusing an input opens an on-screen keyboard. */
  const TOUCH = style.media("touch");

  const app = useApp();
  const client = app.client;
  const { foundCollections, foundTracks } = app.library.server;

  let query = $state(keptUrl().searchParams.get("q") ?? app.lastSearch);
  let chosenKind = $state(kindIn(keptUrl()));
  let searches = $state<string[]>([]);
  let container = $state<HTMLElement>();
  let field = $state<HTMLInputElement>();

  const remote = $derived(app.library.remote);
  /** The search that the server was asked for, which follows typing with a pause. */
  let sought = $state(untrack(() => query));

  type Results = Pick<NonNullable<ReturnType<typeof searchPageData>>, "counts"> & {
    query: string;
    collections: readonly (Collection | undefined)[];
    tracks: readonly (Track | undefined)[];
  };

  /** What was found together, so that tracks and collections do not change one after the other. */
  let lastFound: Results | null = null;

  /**
   * What the server found. While another search or kind is under way, the results of the last one
   * stand in for them, as a part.
   */
  const found = $derived.by((): Load<Results, Results> => {
    const both = [foundTracks.state, foundCollections.state] as const;
    const [tracksFound, collectionsFound] = both;
    const failure = both.find(({ status }) => status === "failed");
    if (failure?.status === "failed") {
      return failure;
    }
    if (
      tracksFound.status === "ready" &&
      collectionsFound.status === "ready" &&
      tracksFound.value.counts
    ) {
      lastFound = {
        query: tracksFound.value.subject.query ?? "",
        collections: collectionsFound.value.items,
        tracks: tracksFound.value.items,
        counts: tracksFound.value.counts,
      };
      return {
        ...tracksFound,
        value: lastFound,
      };
    }
    return lastFound
      ? {
          status: "partial",
          value: lastFound,
          rest: {
            status: "loading",
          },
        }
      : {
          status: "loading",
        };
  });

  /** Results from the server, from the device, or of the search that the page came with. */
  const answer = $derived.by((): Load<Results, Results> => {
    const held =
      remote && shown(found) ? null : searchPageData(app.library.contents, query, searchReadings);
    if (!held || held.pending) {
      return remote
        ? found
        : {
            status: app.library.status === "error" ? "failed" : "loading",
            error: null,
          };
    }
    const value = {
      ...held,
      query,
    };
    return {
      status: "ready",
      value,
      refresh: !remote ? null : found.status === "failed" ? found : { status: "loading" },
    };
  });
  const results = $derived(query.trim() ? shown(answer) : null);

  const search: Loadable<Results, Results> = {
    get state() {
      return answer;
    },
    retry() {
      foundTracks.retry();
      foundCollections.retry();
    },
  };

  /** Whether the results shown are still those of an earlier search. */
  const searching = $derived(
    remote && shown(found) !== null && (query !== sought || found.status === "partial"),
  );

  $effect(() => {
    if (!remote) {
      return;
    }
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

  $effect(() => {
    if (!remote || !sought.trim()) {
      return;
    }
    foundTracks.open({ kinds: ["track"], query: sought });
    foundCollections.open({
      kinds: chosenKind && chosenKind !== "track" ? [chosenKind] : ["album", "artist", "playlist"],
      query: sought,
    });
  });
  watchLibrary(app.library, [foundTracks, foundCollections]);

  /** Everything found, to play on through: the list from the server holds only what was drawn. */
  const foundQueue = () =>
    app.library.server.trackIds({
      of: "search",
      q: results?.query ?? sought,
    });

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
  /** What was found, with places for what is still on its way. */
  const collections = $derived.by((): readonly (Collection | undefined)[] => {
    if (!results || kind === "track") {
      return [];
    }
    if (found.status === "ready" && remote) {
      return found.value.collections;
    }
    const { counts } = results;
    const known = results.collections.filter((item) => item && (!kind || item.kind === kind));
    return padded(known, kind ? counts[kind] : counts.album + counts.artist + counts.playlist);
  });
  const tracks = $derived(
    results && (!kind || kind === "track") ? padded(results.tracks, results.counts.track) : [],
  );

  function padded<T>(items: readonly T[], length: number): readonly (T | undefined)[] {
    return items.length >= length ? items : Array.from({ length }, (_, index) => items[index]);
  }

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

<svelte:head><title>{$t`Search`} · Streamist</title></svelte:head>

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
  <PageIntro title={$t`Search`} />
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
  {#if query.trim()}
    <LoadState of={search} loading={loadingResults}>
      {#snippet children(answered)}
        <p {...style("mt-5 text-muted")}>
          <Trans>
            Results for “<strong>{answered.query}</strong>” ({app.formatCount(total)})
          </Trans>
        </p>
        {#if foundKinds.length > 1}
          <div
            {...style("flex mt-5 flex-wrap gap-2")}
            role="group"
            aria-label={$t`Kind of results`}
          >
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
                  // While another kind is on its way, places are not those of the list.
                  if (found.status === "ready" && remote) {
                    foundCollections.draw(start, end);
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
              <TrackList
                {tracks}
                queue={remote ? foundQueue : undefined}
                ondraw={(start, end) => {
                  if (remote) {
                    foundTracks.draw(start, end);
                  }
                }}
              />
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
