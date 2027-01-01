<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  let {
    onNavigate,
  }: {
    onNavigate: () => void;
  } = $props();

  const app = useApp();
</script>

<!-- Navigation link to the native app download in Settings; hidden when running as an installed PWA. -->
{#if app.downloadableApp && app.device.values.appLink}
  <div {...style("flex items-center standalone:hidden")}>
    <a
      {...style("min-w-0 flex-1 sidebar-nav-link")}
      href={app.client.href("/settings#get-app")}
      onclick={onNavigate}
    >
      <span
        {...style(
          app.downloadableApp === "windows" ? "icon-lucide--laptop" : "icon-lucide--smartphone",
          "flex-none text-[19px]",
        )}
      ></span>
      <span {...style("truncate")}>
        {app.downloadableApp === "windows" ? $t`Windows app` : $t`Android app`}
      </span>
    </a>
    <button
      {...style("flex-none button-icon")}
      type="button"
      aria-label={$t`Hide this link`}
      onclick={() => {
        app.device.set("appLink", false);
      }}
    >
      <span {...style("icon-lucide--x")}></span>
    </button>
  </div>
{/if}
