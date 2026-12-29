<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  let canGoBack = $state(false);
  let canGoForward = $state(false);

  onMount(() => {
    const { navigation } = window;
    const update = () => {
      ({ canGoBack, canGoForward } = navigation);
    };
    update();
    navigation.addEventListener("currententrychange", update);
    return () => {
      navigation.removeEventListener("currententrychange", update);
    };
  });
</script>

<!-- Hidden on Android, where system back gestures and buttons handle navigation. -->
<div {...style("hidden -ml-2 flex-none title-bar:flex title-bar:-translate-y-px")}>
  <button
    {...style("button-icon title-bar-button-colors")}
    type="button"
    disabled={!canGoBack}
    aria-label={$t`Back`}
    data-tooltip={$t`Back (Alt+←)`}
    onclick={() => {
      history.back();
    }}
  >
    <span {...style("icon-lucide--chevron-left text-xl")}></span>
  </button>
  <button
    {...style("button-icon title-bar-button-colors")}
    type="button"
    disabled={!canGoForward}
    aria-label={$t`Forward`}
    data-tooltip={$t`Forward (Alt+→)`}
    onclick={() => {
      history.forward();
    }}
  >
    <span {...style("icon-lucide--chevron-right text-xl")}></span>
  </button>
</div>
