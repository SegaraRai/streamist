<script lang="ts">
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { errorMessage } from "#lib/i18n.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { chooseClosing, closingChoice, type ClosingChoice } from "#platform/client";

  const app = useApp();

  let choice = $state<ClosingChoice | null>(null);

  onMount(() => {
    closingChoice().then(
      (saved) => {
        choice = saved;
      },
      (cause: unknown) => {
        console.error("What closing the app does is unknown", cause);
      },
    );
  });

  async function choose(stays: boolean) {
    try {
      await chooseClosing(stays);
    } catch (cause) {
      app.error = errorMessage(cause, msg`Could not save this setting`);
    }
    // Reload current app state, including after a failed update.
    choice = await closingChoice();
  }
</script>

{#if choice}
  <label {...style("settings-preference")}>
    <span {...style("settings-preference-copy")}>
      <strong>
        {choice.what === "app" ? $t`When you close the app` : $t`When you close the window`}
      </strong>
      <small {...style("settings-preference-description")}>
        {choice.what === "app"
          ? $t`Choose what happens to the music when you swipe Streamist away from your recent apps.`
          : $t`When minimized to the notification area, playback, uploads, and conversions continue in the background.`}
      </small>
    </span>
    <select
      {...style("settings-preference-control")}
      value={choice.stays ? "stay" : "end"}
      onchange={(event) => {
        void choose(event.currentTarget.value === "stay");
      }}
    >
      {#if choice.what === "app"}
        <option value="stay">{$t`Keep playing`}</option>
        <option value="end">{$t`Stop the music`}</option>
      {:else}
        <option value="end">{$t`Quit Streamist`}</option>
        <option value="stay">{$t`Keep in the notification area`}</option>
      {/if}
    </select>
  </label>
{/if}
