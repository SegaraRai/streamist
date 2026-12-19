<script lang="ts">
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { useApp } from "#lib/state.svelte.ts";
  import Avatar from "#lib/ui/Avatar.svelte";
  import { menuPopover } from "#lib/ui/popover.ts";

  import { currentPreviewScenario, previewScenarioHref } from "./playback.ts";
  import {
    fixtureProfileCounts,
    fixtureProfileIds,
    isFixtureProfileId,
    type FixtureProfileId,
  } from "./profiles.ts";
  import { previewScenarios } from "./scenarios.ts";

  const app = useApp();
  const client = app.client;

  let {
    onNavigate,
  }: {
    onNavigate: () => void;
  } = $props();

  const menuId = "fixture-account-menu";
  let activeProfile = $state<FixtureProfileId>("standard");
  let currentScenario = $state<string | null>(null);

  function readProfileCookie(): FixtureProfileId {
    const match = /(?:^|;\s*)streamist_fixture_profile=([^;]+)/u.exec(document.cookie);
    const value = match?.[1] ? decodeURIComponent(match[1]) : null;
    return isFixtureProfileId(value) ? value : "standard";
  }

  onMount(() => {
    activeProfile = readProfileCookie();
    currentScenario = currentPreviewScenario().id;
  });

  const trigger = style.ref("trigger");
  const fixtureProfileName = (profile: FixtureProfileId) =>
    profile === "standard"
      ? "Standard library"
      : profile === "empty"
        ? "Empty library"
        : "Large library";
  const accountName = $derived(fixtureProfileName(activeProfile));
  const accountId = $derived(`fixture:${activeProfile}`);
  const profileSummary = (profile: FixtureProfileId) => {
    const counts = fixtureProfileCounts[profile];
    const collections = counts.albums + counts.artists + counts.playlists;
    return [
      `${String(counts.tracks)} ${counts.tracks === 1 ? "track" : "tracks"}`,
      `${String(collections)} ${collections === 1 ? "collection" : "collections"}`,
    ];
  };

  function switchFixtureProfile(profile: FixtureProfileId) {
    if (profile === activeProfile) {
      return;
    }
    document.cookie = `streamist_fixture_profile=${profile}; Path=/; SameSite=Lax`;
    activeProfile = profile;
    onNavigate();
    // Full load so SSR bootstrap, client session, and offline DB start fresh for the chosen profile.
    location.assign(client.href("/"));
  }
</script>

<!-- Development-only fixture switcher; stays in English and is excluded from i18n catalogs. -->
<div {...style(style.anchorScope([trigger]), "mt-4 pt-3 border-line border-t")}>
  <button
    {...style(
      trigger,
      trigger.asAnchor(),
      "flex min-h-12 w-full px-2 py-1.5 items-center gap-2.5 text-left rounded-ui-sm actionable:afvh:bg-surface",
    )}
    type="button"
    aria-label="Switch preview library"
    popovertarget={menuId}
  >
    <Avatar {...style("size-8 flex-none")} id={accountId} />
    <span {...style("flex-copy")}>
      <strong {...style("truncate")}>
        {accountName}
      </strong>
      <span {...style("flex min-w-0 gap-3 text-xs text-muted")}>
        {#each profileSummary(activeProfile) as part}
          <span {...style("truncate")}>{part}</span>
        {/each}
      </span>
    </span>
    <span
      {...style("icon-lucide--chevrons-up-down flex-none text-base text-muted")}
      aria-hidden="true"
    ></span>
  </button>
  <div
    use:menuPopover
    {...style(
      trigger.positionAnchor(),
      "fixed inset-auto z-80 grid my-2 w-[anchor-size(width)] min-w-[min(17rem,90vw)] p-1.5 gap-1 bg-raised border border-line shadow-2xl",
      "[position-area:block-start_span-inline-end] [position-try-fallbacks:flip-block,flip-inline] not-[:popover-open]:hidden backdrop:bg-transparent",
    )}
    id={menuId}
    popover="auto"
    role="menu"
    aria-label="Preview libraries"
  >
    {#each fixtureProfileIds as profile}
      <button
        {...style(
          "grid min-h-12 px-3 py-2 grid-cols-[auto_1fr_auto] items-center gap-x-3 text-left rounded-ui-sm aria-checked:bg-hover actionable:ah:bg-hover",
        )}
        type="button"
        role="menuitemradio"
        aria-checked={activeProfile === profile}
        onclick={() => {
          switchFixtureProfile(profile);
        }}
      >
        <Avatar {...style("size-7 row-span-2")} id={`fixture:${profile}`} />
        <strong>
          {fixtureProfileName(profile)}
        </strong>
        {#if activeProfile === profile}
          <span {...style("icon-lucide--check row-span-2 text-accent-text")} aria-hidden="true"
          ></span>
        {/if}
        <span {...style("flex col-start-2 gap-3 text-xs text-muted")}>
          {#each profileSummary(profile) as part}
            <span>{part}</span>
          {/each}
        </span>
      </button>
    {/each}
    <p {...style("px-3 pt-2 pb-1 text-xs text-muted border-line border-t")}>Preview scenarios</p>
    {#each previewScenarios as scenario (scenario.id)}
      <a
        {...style(
          "grid px-3 py-1.5 grid-cols-[1fr_auto] items-center gap-x-3 rounded-ui-sm aria-current:bg-hover actionable:ah:bg-hover",
        )}
        href={client.href(previewScenarioHref(scenario))}
        role="menuitem"
        title={scenario.description}
        aria-current={currentScenario === scenario.id ? "true" : undefined}
        data-sveltekit-reload
        data-preview-scenario={scenario.id}
      >
        <span {...style("text-sm")}>{scenario.title}</span>
        {#if currentScenario === scenario.id}
          <span {...style("icon-lucide--check text-accent-text")} aria-hidden="true"></span>
        {/if}
      </a>
    {/each}
  </div>
</div>
