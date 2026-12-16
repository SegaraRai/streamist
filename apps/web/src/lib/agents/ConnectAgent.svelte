<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { useApp } from "#lib/state.svelte.ts";
  import { instanceOrigin } from "#platform/client";

  const app = useApp();

  let origin = $state<string | null>(null);
  let copied = $state<string | null>(null);

  onMount(() => {
    instanceOrigin(app.client).then(
      (value) => {
        origin = value;
      },
      (error: unknown) => {
        console.error("The server's address is unavailable", error);
      },
    );
  });

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    copied = text;
  }
</script>

{#snippet copyable(text: string)}
  <div {...style("flex mt-2 items-center gap-2")}>
    <code
      {...style(
        "min-w-0 px-3 py-2 flex-1 font-mono text-sm break-all bg-raised rounded-ui-sm border border-line select-all",
      )}
    >
      {text}
    </code>
    <button
      {...style("flex-none button-icon")}
      type="button"
      aria-label={copied === text ? $t`Copied` : $t`Copy`}
      onclick={() => {
        void copy(text);
      }}
    >
      <span {...style(copied === text ? "icon-lucide--check" : "icon-lucide--copy")}></span>
    </button>
  </div>
{/snippet}

<div {...style("settings-list")}>
  <div {...style("settings-row")}>
    <span {...style("settings-icon")}>
      <span {...style("icon-lucide--server")}></span>
    </span>
    <div {...style("settings-row-content")}>
      <strong>
        {$t`MCP server`}
      </strong>
      <p {...style("settings-row-description")}>
        {$t`Add this address to your agent as a remote MCP server. The agent can then search and organize your library and control playback.`}
      </p>
      {#if origin}
        {@render copyable(`${origin}/mcp`)}
      {/if}
    </div>
  </div>
  <div {...style("settings-row")}>
    <span {...style("settings-icon")}>
      <span {...style("icon-lucide--terminal")}></span>
    </span>
    <div {...style("settings-row-content")}>
      <strong>
        {$t`Command line`}
      </strong>
      <p {...style("settings-row-description")}>
        {$t`For an agent that runs commands, or for yourself. It also imports and downloads music files. Install it, then sign in.`}
      </p>
      {@render copyable("npm install -g @streamist/cli")}
      {#if origin}
        {@render copyable(`streamist login ${origin}`)}
      {/if}
    </div>
  </div>
</div>
