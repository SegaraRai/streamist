<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useClient } from "#lib/client-context.svelte.ts";
  import SettingsSection from "#lib/settings/SettingsSection.svelte";

  import { appVersion } from "./version.ts";

  let {
    serverVersion,
  }: {
    /** The server's version, which differs from an installed app's until both are updated. */
    serverVersion?: string;
  } = $props();

  const client = useClient();
</script>

<SettingsSection id="about" title={$t`About Streamist`}>
  <div {...style("item-list")}>
    <div {...style("justify-between item-row")}>
      <strong>
        {$t`Version`}
      </strong>
      <span {...style("pr-3 text-right text-muted tabular-nums select-text")}>
        {#if serverVersion && serverVersion !== appVersion}
          {$t`This app ${appVersion} · Server ${serverVersion}`}
        {:else}
          {appVersion}
        {/if}
      </span>
    </div>
    <a {...style("item-row hover:bg-current/5")} href={client.href("/settings/licenses")}>
      <span {...style("item-row-content")}>
        <strong>
          {$t`Licenses`}
        </strong>
        <span {...style("block item-row-description")}>
          {$t`Streamist is open source, and so are the libraries it is built with.`}
        </span>
      </span>
      <span {...style("text-muted button-icon-shape")}>
        <span {...style("icon-lucide--chevron-right")}></span>
      </span>
    </a>
  </div>
</SettingsSection>
