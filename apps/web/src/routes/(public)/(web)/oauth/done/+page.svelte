<!--
  Landing page that the CLI and Windows app redirect the browser to after completing sign-in.
-->
<script lang="ts">
  import { page } from "$app/state";
  import { SIGN_IN_RESULTS } from "@streamist/core/api";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import ConnectCard from "#lib/oauth/ConnectCard.svelte";

  const result = $derived(
    SIGN_IN_RESULTS.find((known) => known === page.url.searchParams.get("result")) ?? "failed",
  );
</script>

<svelte:head>
  <title>{$t`Connect an app`} · Streamist</title>
</svelte:head>

<ConnectCard>
  <div {...style("flex mt-5 items-center gap-4")}>
    <span
      {...style(
        "grid size-11 flex-none place-items-center bg-current/10 rounded-full",
        {
          connected: "text-success",
          declined: "text-muted",
          failed: "text-danger",
        }[result],
      )}
      aria-hidden="true"
    >
      <span
        {...style(
          "text-xl",
          {
            connected: "icon-lucide--check",
            declined: "icon-lucide--x",
            failed: "icon-lucide--circle-alert",
          }[result],
        )}
      ></span>
    </span>
    <h1 {...style("min-w-0 text-2xl font-semibold tracking-tight")}>
      {
        {
          connected: $t`The app is connected`,
          declined: $t`You did not connect the app`,
          failed: $t`The app could not be connected`,
        }[result]
      }
    </h1>
  </div>
  <p {...style("mt-4 text-muted")}>
    {
      {
        connected: $t`You can close this page and go back to the app.`,
        declined: $t`You can close this page. To connect later, start again from the app.`,
        failed: $t`Close this page and start again from the app.`,
      }[result]
    }
  </p>
  <a {...style("mt-8 button-secondary button-size-lg")} href="/">
    {$t`Return to Streamist`}
  </a>
</ConnectCard>
