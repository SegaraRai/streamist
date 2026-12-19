<script lang="ts">
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import Avatar from "#lib/ui/Avatar.svelte";

  import { currentPreviewScenario } from "./playback.ts";
  import { isFixtureProfileId, type FixtureProfileId } from "./profiles.ts";
  import ScenarioDialog from "./ScenarioDialog.svelte";

  let {
    onNavigate,
  }: {
    onNavigate: () => void;
  } = $props();

  let dialogOpen = $state(false);
  let activeProfile = $state<FixtureProfileId>("standard");
  let scenarioTitle = $state("Only this device");

  function readProfileCookie(): FixtureProfileId {
    const match = /(?:^|;\s*)streamist_fixture_profile=([^;]+)/u.exec(document.cookie);
    const value = match?.[1] ? decodeURIComponent(match[1]) : null;
    return isFixtureProfileId(value) ? value : "standard";
  }

  onMount(() => {
    activeProfile = readProfileCookie();
    scenarioTitle = currentPreviewScenario().title;
  });

  const profileLabel = $derived(
    activeProfile === "standard"
      ? "Standard library"
      : activeProfile === "empty"
        ? "Empty library"
        : "Large library",
  );
  const accountId = $derived(`fixture:${activeProfile}`);
</script>

<!-- Development-only fixture trigger in the app sidebar; stays in English and is excluded from i18n. -->
<div {...style("mt-4 pt-3 border-line border-t")}>
  <button
    {...style(
      "flex min-h-12 w-full px-2 py-1.5 items-center gap-2.5 text-left rounded-ui-sm actionable:afvh:bg-surface",
    )}
    type="button"
    aria-label="Open preview studio"
    onclick={() => {
      dialogOpen = true;
    }}
  >
    <Avatar {...style("size-8 flex-none")} id={accountId} />
    <span {...style("flex-copy")}>
      <strong {...style("truncate")}>
        {profileLabel}
      </strong>
      <span {...style("truncate text-xs text-muted")}>
        {scenarioTitle}
      </span>
    </span>
    <span
      {...style("icon-lucide--sliders-horizontal flex-none text-base text-muted")}
      aria-hidden="true"
    ></span>
  </button>
</div>

<ScenarioDialog bind:open={dialogOpen} onSelect={onNavigate} />
