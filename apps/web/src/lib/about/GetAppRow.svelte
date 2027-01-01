<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useInstanceOrigin } from "#lib/instance-origin.svelte.ts";
  import { useApp } from "#lib/state.svelte.ts";

  import { appDownloadUrl } from "./app-download.ts";
  import { releaseUrl } from "./app-update.svelte.ts";
  import { appVersion } from "./version.ts";

  const app = useApp();
  const instance = useInstanceOrigin();

  const host = $derived(instance.current && new URL(instance.current).host);
</script>

<!-- Open links in a new tab so navigating to a non-download page does not interrupt playback. -->
{#if app.downloadableApp}
  <div {...style("settings-preference")} id="get-app">
    <div {...style("settings-preference-copy")}>
      <strong>
        {app.downloadableApp === "windows" ? $t`Streamist for Windows` : $t`Streamist for Android`}
      </strong>
      <small {...style("settings-preference-description")}>
        {app.downloadableApp === "windows"
          ? $t`Browse your full library offline and transcode imports locally on this computer. Windows may show a warning before running the unsigned installer.`
          : $t`Browse your full library offline. Requires a 64-bit device running Android 14 or later. Because it is installed outside Google Play, Android may ask for install permission or a Play Protect scan.`}
      </small>
      {#if host}
        <small {...style("settings-preference-description")}>
          {$t`Enter ${host} as the server URL when signing in.`}
        </small>
      {/if}
      <small>
        <a
          {...style("text-accent-text font-semibold actionable:ah:underline")}
          href={releaseUrl(appVersion)}
          target="_blank"
          rel="noreferrer"
        >
          {$t`What's new and downloads`}
        </a>
      </small>
    </div>
    <a
      {...style("flex-none button-secondary button-fit max-split:self-start")}
      href={appDownloadUrl(app.downloadableApp, appVersion)}
      target="_blank"
      rel="noreferrer"
    >
      <span {...style("icon-lucide--download flex-none")} aria-hidden="true"></span>
      {$t`Download`}
    </a>
  </div>
{/if}
