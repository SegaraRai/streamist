<script lang="ts">
  import { page } from "$app/state";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { currentPreviewScenario } from "./playback.ts";
  import ScenarioDialog from "./ScenarioDialog.svelte";

  let open = $state(false);
  let scenarioTitle = $state("Preview");

  const isAppRoute = $derived(Boolean(page.route.id?.startsWith("/(app)")));

  onMount(() => {
    scenarioTitle = currentPreviewScenario().title;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        open = !open;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  });
</script>

{#if !isAppRoute}
  <button
    {...style(
      "fixed right-4 bottom-4 z-90 flex px-3 py-2 items-center gap-2 text-xs text-ink font-medium bg-raised rounded-full border border-line shadow-xl actionable:ah:bg-hover",
    )}
    type="button"
    aria-label="Open preview studio"
    onclick={() => {
      open = true;
    }}
  >
    <span
      {...style("icon-lucide--sliders-horizontal text-sm text-accent-text")}
      aria-hidden="true"
    ></span>
    <span>Preview: {scenarioTitle}</span>
  </button>
{/if}

<ScenarioDialog bind:open />
