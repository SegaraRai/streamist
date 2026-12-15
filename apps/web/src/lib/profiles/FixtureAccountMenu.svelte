<script lang="ts">
  import { goto } from "$app/navigation";
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import {
    currentPreviewScenario,
    previewScenarioHref,
    previewScenarios,
  } from "#lib/preview/preview.ts";
  import {
    fixtureProfileCounts,
    fixtureProfileIds,
    type FixtureProfileId,
  } from "#lib/profiles/fixtures.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Avatar from "#lib/ui/Avatar.svelte";
  import { closePopoverOnAction } from "#lib/ui/popover.ts";

  const app = useApp();
  const client = app.client;

  let {
    serverFixtureProfile,
    onNavigate,
  }: {
    serverFixtureProfile: FixtureProfileId | null;
    onNavigate: () => void;
  } = $props();

  const menuId = "fixture-account-menu";
  let currentScenario = $state<string | null>(null);
  onMount(() => {
    currentScenario = currentPreviewScenario().id;
  });
  const trigger = style.ref("trigger");
  const activeFixtureProfile = $derived(serverFixtureProfile ?? app.fixtureProfile);
  const fixtureProfileName = (profile: FixtureProfileId) =>
    profile === "standard"
      ? $t`Standard library`
      : profile === "empty"
        ? $t`Empty library`
        : $t`Large library`;
  const accountName = $derived(fixtureProfileName(activeFixtureProfile));
  const accountId = $derived(`fixture:${activeFixtureProfile}`);
  const profileSummary = (profile: FixtureProfileId) => {
    const counts = fixtureProfileCounts[profile];
    const collections = counts.albums + counts.artists + counts.playlists;
    return [
      $plural(counts.tracks, { one: "# track", other: "# tracks" }),
      $plural(collections, { one: "# collection", other: "# collections" }),
    ];
  };

  async function switchFixtureProfile(profile: FixtureProfileId) {
    if (profile === activeFixtureProfile) {
      return;
    }
    document.cookie = `streamist_fixture_profile=${profile}; Path=/; SameSite=Lax`;
    await app.switchFixtureProfile(profile);
    onNavigate();
    await goto(client.href("/"), { invalidateAll: true });
  }
</script>

<div {...style(style.anchorScope([trigger]), "mt-4 pt-3 border-line border-t")}>
  <button
    {...style(
      trigger,
      trigger.asAnchor(),
      "flex min-h-12 w-full px-2 py-1.5 items-center gap-2.5 text-left rounded-ui-sm actionable:afvh:bg-surface",
    )}
    type="button"
    aria-label={$t`Switch preview library`}
    popovertarget={menuId}
  >
    <Avatar {...style("size-8")} id={accountId} />
    <span {...style("flex-copy")}>
      <strong {...style("truncate")}>
        {accountName}
      </strong>
      <span {...style("flex gap-3 text-muted text-xs")}>
        {#each profileSummary(activeFixtureProfile) as part}
          <span {...style("truncate")}>{part}</span>
        {/each}
      </span>
    </span>
    <span {...style("icon-lucide--chevrons-up-down text-base text-muted")} aria-hidden="true"
    ></span>
  </button>
  <div
    use:closePopoverOnAction
    {...style(
      trigger.positionAnchor(),
      "fixed inset-auto z-80 grid my-2 w-(--anchor-width) min-w-[min(17rem,90vw)] p-1.5 gap-1 bg-raised border border-line shadow-2xl [--anchor-width:anchor-size(width)]",
      "[position-area:block-start_span-inline-end] [position-try-fallbacks:flip-block,flip-inline] not-[:popover-open]:hidden backdrop:bg-transparent",
    )}
    id={menuId}
    popover="auto"
    role="menu"
    aria-label={$t`Preview libraries`}
  >
    {#each fixtureProfileIds as profile}
      <button
        {...style(
          "grid min-h-12 px-3 py-2 grid-cols-[auto_1fr_auto] items-center gap-x-3 text-left rounded-ui-sm aria-checked:bg-hover actionable:ah:bg-hover",
        )}
        type="button"
        role="menuitemradio"
        aria-checked={activeFixtureProfile === profile}
        onclick={() => {
          void switchFixtureProfile(profile);
        }}
      >
        <Avatar {...style("size-7 row-span-2")} id={`fixture:${profile}`} />
        <strong>
          {fixtureProfileName(profile)}
        </strong>
        {#if activeFixtureProfile === profile}
          <span {...style("icon-lucide--check row-span-2 text-accent-text")} aria-hidden="true"
          ></span>
        {/if}
        <span {...style("flex col-start-2 gap-3 text-muted text-xs")}>
          {#each profileSummary(profile) as part}
            <span>{part}</span>
          {/each}
        </span>
      </button>
    {/each}
    <!-- A development tool: scenario names stay in English. -->
    <p {...style("px-3 pt-2 pb-1 text-muted text-xs border-line border-t")}>Preview scenarios</p>
    {#each previewScenarios as scenario (scenario.id)}
      <!-- A full load, so the app starts over in the scenario. -->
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
