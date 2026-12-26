<!--
  Where `/oauth/authorize` sends the browser when it cannot trust the app with the person. What it
  shows comes from its address only in fixed forms: see `readAuthorizationFailure`.
-->
<script lang="ts">
  import { page } from "$app/state";
  import {
    authorizationMaySucceedLater,
    describeAuthorizationProblem,
    readAuthorizationFailure,
  } from "@streamist/core/api";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { appVersion } from "#lib/about/version.ts";
  import ConnectCard from "#lib/oauth/ConnectCard.svelte";

  const failure = $derived(readAuthorizationFailure(page.url.searchParams));

  // In English whatever the language of the page is, for whoever reads the report.
  const details = $derived(
    failure
      ? [
          ["Problem", describeAuthorizationProblem(failure)],
          ["Code", failure.problem],
          ["Client", failure.client],
          ["Redirects to", failure.redirect],
          ["Request", failure.request],
          ["Streamist", appVersion],
        ].filter((detail): detail is [string, string] => detail[1] !== undefined)
      : [],
  );

  let copied = $state(false);

  async function copy() {
    await navigator.clipboard.writeText(
      details.map(([name, value]) => `${name}: ${value}`).join("\n"),
    );
    copied = true;
  }
</script>

<svelte:head>
  <title>{$t`Connect an app`} · Streamist</title>
</svelte:head>

<ConnectCard>
  <h1 {...style("mt-3 text-2xl font-semibold")}>
    {$t`This app can't be connected`}
  </h1>
  <p {...style("mt-4 text-danger")} role="alert">
    {#if !failure}
      {$t`Open this page from the app you want to connect.`}
    {:else if failure.problem === "rate_limited"}
      {$t`There were too many attempts. Wait a minute, then start again from the app.`}
    {:else if authorizationMaySucceedLater(failure)}
      {$t`Streamist could not get the app's details. Start again from the app in a moment.`}
    {:else}
      {$t`The app asked in a way that Streamist does not accept. You cannot fix this here: report it with the details below.`}
    {/if}
  </p>
  {#if failure}
    <section {...style("mt-6 p-4 bg-raised rounded-ui-sm border border-line")}>
      <div {...style("flex items-center justify-between gap-2")}>
        <h2 {...style("text-sm font-semibold")}>
          {$t`Details for a report`}
        </h2>
        <button
          {...style("flex-none button-icon")}
          type="button"
          aria-label={copied ? $t`Copied` : $t`Copy`}
          onclick={() => {
            void copy();
          }}
        >
          <span {...style(copied ? "icon-lucide--check" : "icon-lucide--copy")}></span>
        </button>
      </div>
      <dl {...style("grid mt-2 grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm")} lang="en">
        {#each details as [name, value] (name)}
          <dt {...style("text-muted")}>
            {name}
          </dt>
          <dd {...style("min-w-0 font-mono wrap-break-word")}>
            {value}
          </dd>
        {/each}
      </dl>
    </section>
  {/if}
  <a {...style("mt-8 button-secondary button-size-lg")} href="/">
    {$t`Return to Streamist`}
  </a>
</ConnectCard>
