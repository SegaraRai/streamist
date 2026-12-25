<script lang="ts">
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { useClient } from "#lib/client-context.svelte.ts";
  import Avatar from "#lib/ui/Avatar.svelte";

  import { currentPreviewScenario, previewScenarioHref } from "./playback.ts";
  import {
    fixtureProfileCounts,
    fixtureProfileIds,
    isFixtureProfileId,
    type FixtureProfileId,
  } from "./profiles.ts";
  import { previewCategories, previewScenarios, type PreviewCategory } from "./scenarios.ts";

  const client = useClient();

  let {
    open = $bindable(false),
    onSelect,
  }: {
    open?: boolean;
    onSelect?: () => void;
  } = $props();

  let dialog = $state<HTMLDialogElement>();
  let activeProfile = $state<FixtureProfileId>("standard");
  let currentScenarioId = $state<string>("alone");
  let selectedCategory = $state<PreviewCategory | "all">("all");
  let query = $state("");
  let resetting = $state(false);

  function readProfileCookie(): FixtureProfileId {
    const match = /(?:^|;\s*)streamist_fixture_profile=([^;]+)/u.exec(document.cookie);
    const value = match?.[1] ? decodeURIComponent(match[1]) : null;
    return isFixtureProfileId(value) ? value : "standard";
  }

  onMount(() => {
    activeProfile = readProfileCookie();
    currentScenarioId = currentPreviewScenario().id;
  });

  $effect(() => {
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      activeProfile = readProfileCookie();
      currentScenarioId = currentPreviewScenario().id;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  });

  const fixtureProfileName = (profile: FixtureProfileId) =>
    profile === "standard" ? "Standard" : profile === "empty" ? "Empty" : "Large";

  const profileSummary = (profile: FixtureProfileId) => {
    const counts = fixtureProfileCounts[profile];
    const collections = counts.albums + counts.artists + counts.playlists;
    return `${String(counts.tracks)} tracks · ${String(collections)} collections`;
  };

  function switchFixtureProfile(profile: FixtureProfileId) {
    if (profile === activeProfile) {
      return;
    }
    document.cookie = `streamist_fixture_profile=${profile}; Path=/; SameSite=Lax`;
    activeProfile = profile;
    open = false;
    onSelect?.();
    location.assign(client.href("/"));
  }

  async function resetMockState() {
    resetting = true;
    try {
      await fetch("/api/__fixtures/reset", { method: "POST" });
      open = false;
      location.reload();
    } finally {
      resetting = false;
    }
  }

  const normalizedQuery = $derived(query.trim().toLowerCase());

  const groupedScenarios = $derived(
    previewCategories
      .filter((cat) => selectedCategory === "all" || cat.id === selectedCategory)
      .map((cat) => ({
        ...cat,
        items: previewScenarios.filter((scenario) => {
          if (scenario.category !== cat.id) {
            return false;
          }
          if (!normalizedQuery) {
            return true;
          }
          return (
            scenario.title.toLowerCase().includes(normalizedQuery) ||
            scenario.description.toLowerCase().includes(normalizedQuery) ||
            scenario.id.toLowerCase().includes(normalizedQuery) ||
            (scenario.density ?? "").includes(normalizedQuery)
          );
        }),
      }))
      .filter((group) => group.items.length > 0),
  );
</script>

<!-- Development-only fixture scenario studio; stays in English and is excluded from i18n. -->
<dialog
  bind:this={dialog}
  {...style(
    "overflow-hidden m-auto max-h-[min(46rem,calc(100svh-2rem))] w-[min(56rem,calc(100vw-2rem))] p-0 text-ink bg-raised rounded-ui-lg border border-line shadow-2xl backdrop:bg-black/60",
  )}
  onclose={() => {
    open = false;
  }}
  onclick={(event) => {
    if (event.target === dialog) {
      open = false;
    }
  }}
>
  <div {...style("grid max-h-[min(46rem,calc(100svh-2rem))] grid-rows-[auto_auto_1fr]")}>
    <header {...style("flex px-5 py-4 items-center justify-between gap-3 border-line border-b")}>
      <div {...style("grid gap-0.5")}>
        <h2 {...style("text-base font-semibold")}>Preview studio</h2>
        <p {...style("text-xs text-muted")}>
          Switch fixture library size, jump to any UI scenario, or reset mock state (Alt+Shift+P).
        </p>
      </div>
      <div {...style("flex items-center gap-2")}>
        <button
          {...style("text-xs button-secondary")}
          type="button"
          disabled={resetting}
          onclick={() => {
            void resetMockState();
          }}
        >
          <span {...style("icon-lucide--rotate-ccw text-sm")} aria-hidden="true"></span>
          <span>
            {resetting ? "Resetting..." : "Reset state"}
          </span>
        </button>
        <button
          {...style("button-icon")}
          type="button"
          aria-label="Close preview studio"
          onclick={() => {
            open = false;
          }}
        >
          <span {...style("icon-lucide--x text-lg")} aria-hidden="true"></span>
        </button>
      </div>
    </header>

    <div {...style("grid px-5 py-3.5 gap-3 bg-surface/50 border-line border-b")}>
      <div {...style("grid gap-2 split:grid-cols-3")}>
        {#each fixtureProfileIds as profile}
          <button
            {...style(
              "flex px-3 py-2 items-center gap-2.5 text-left bg-raised rounded-ui-sm border border-line aria-checked:border-accent actionable:ah:bg-hover",
            )}
            type="button"
            role="radio"
            aria-checked={activeProfile === profile}
            onclick={() => {
              switchFixtureProfile(profile);
            }}
          >
            <Avatar {...style("size-7 flex-none")} id={`fixture:${profile}`} />
            <span {...style("grid min-w-0 flex-1")}>
              <strong {...style("text-sm")}>
                {fixtureProfileName(profile)} library
              </strong>
              <span {...style("truncate text-xs text-muted")}>
                {profileSummary(profile)}
              </span>
            </span>
            {#if activeProfile === profile}
              <span {...style("icon-lucide--check text-accent-text")} aria-hidden="true"></span>
            {/if}
          </button>
        {/each}
      </div>

      <div {...style("flex flex-wrap items-center gap-2")}>
        <input
          {...style("w-full form-control split:w-64")}
          type="search"
          placeholder="Filter scenarios (empty, busy, 429...)"
          bind:value={query}
        />
        <div {...style("flex flex-wrap gap-1.5")} role="tablist" aria-label="Scenario categories">
          <button
            {...style(
              "px-2.5 py-1 text-xs rounded-full border border-line aria-selected:text-accent-text aria-selected:bg-hover aria-selected:border-accent actionable:ah:bg-hover",
            )}
            type="button"
            role="tab"
            aria-selected={selectedCategory === "all"}
            onclick={() => {
              selectedCategory = "all";
            }}
          >
            All ({previewScenarios.length})
          </button>
          {#each previewCategories as cat (cat.id)}
            <button
              {...style(
                "px-2.5 py-1 text-xs rounded-full border border-line aria-selected:text-accent-text aria-selected:bg-hover aria-selected:border-accent actionable:ah:bg-hover",
              )}
              type="button"
              role="tab"
              aria-selected={selectedCategory === cat.id}
              onclick={() => {
                selectedCategory = cat.id;
              }}
            >
              {cat.label}
            </button>
          {/each}
        </div>
      </div>
    </div>

    <div {...style("grid overflow-y-auto p-5 content-start gap-6")}>
      {#if groupedScenarios.length === 0}
        <p {...style("py-8 text-center text-sm text-muted")}>
          No scenarios match "{query}".
        </p>
      {:else}
        {#each groupedScenarios as group (group.id)}
          <section {...style("grid gap-2.5")}>
            <h3 {...style("text-xs text-muted font-semibold tracking-wide uppercase")}>
              {group.label}
            </h3>
            <div {...style("grid gap-2 split:grid-cols-2")}>
              {#each group.items as scenario (scenario.id)}
                <a
                  {...style(
                    "grid p-3 gap-1 bg-canvas/50 rounded-ui-sm border border-line aria-current:bg-hover aria-current:border-accent actionable:ah:bg-hover",
                  )}
                  href={client.href(previewScenarioHref(scenario))}
                  aria-current={currentScenarioId === scenario.id ? "true" : undefined}
                  data-sveltekit-reload
                  data-preview-scenario={scenario.id}
                  onclick={() => {
                    open = false;
                    onSelect?.();
                  }}
                >
                  <div {...style("flex items-center justify-between gap-2")}>
                    <span {...style("text-sm text-ink font-medium")}>
                      {scenario.title}
                    </span>
                    <div {...style("flex flex-none items-center gap-1.5")}>
                      {#if scenario.density}
                        <span
                          {...style(
                            "px-1.5 py-0.5 text-[11px] rounded-ui-sm",
                            {
                              empty: "text-muted bg-surface border border-line",
                              busy: "text-accent-text bg-hover",
                              typical: "text-ink bg-surface",
                            }[scenario.density],
                          )}
                        >
                          {scenario.density}
                        </span>
                      {/if}
                      {#if currentScenarioId === scenario.id}
                        <span {...style("icon-lucide--check text-accent-text")} aria-hidden="true"
                        ></span>
                      {/if}
                    </div>
                  </div>
                  <p {...style("text-xs text-muted")}>
                    {scenario.description}
                  </p>
                </a>
              {/each}
            </div>
          </section>
        {/each}
      {/if}
    </div>
  </div>
</dialog>
