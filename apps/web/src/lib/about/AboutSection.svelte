<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useClient } from "#lib/client-context.svelte.ts";
  import SettingsSection from "#lib/settings/SettingsSection.svelte";

  import UpdateRow from "./UpdateRow.svelte";
  import { appVersion } from "./version.ts";

  let {
    serverVersion,
  }: {
    /** The server's version, which differs from an installed app's until both are updated. */
    serverVersion?: string | undefined;
  } = $props();

  const client = useClient();
  const versionsDiffer = $derived(Boolean(serverVersion) && serverVersion !== appVersion);
</script>

<SettingsSection id="about" title={$t`About Streamist`}>
  <div {...style("item-list")}>
    <div {...style("item-row")}>
      <span {...style("item-row-icon")}>
        <span {...style("icon-lucide--info")}></span>
      </span>
      <!-- Two versions leave no room for the name on a narrow screen, so they go below it. -->
      <div
        {...style(versionsDiffer ? "item-row-body" : "flex min-w-0 flex-1 items-center gap-x-3.5")}
      >
        <div {...style("item-row-content")}>
          <strong>
            {$t`Version`}
          </strong>
        </div>
        <span
          {...style(
            "pr-2.5 text-right text-muted tabular-nums select-text",
            versionsDiffer && "max-split:text-left",
          )}
        >
          {#if serverVersion && versionsDiffer}
            {$t`This app ${appVersion} · Server ${serverVersion}`}
          {:else}
            {appVersion}
          {/if}
        </span>
      </div>
    </div>
    <UpdateRow />
    <a {...style("item-row hover:bg-current/5")} href={client.href("/settings/licenses")}>
      <span {...style("item-row-icon")}>
        <span {...style("icon-lucide--scale")}></span>
      </span>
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
