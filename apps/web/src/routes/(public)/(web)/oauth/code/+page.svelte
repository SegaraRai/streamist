<!--
  Where the consent page sends the person when the CLI runs on a computer that this browser cannot
  reach, such as one used over SSH: they copy the code into its terminal.
-->
<script lang="ts">
  import { page } from "$app/state";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import Wordmark from "#lib/ui/Wordmark.svelte";

  // Only what looks like a code: a link must not put words of its own on this page.
  const code = $derived(
    /^[A-Za-z0-9_-]{43}$/u.exec(page.url.searchParams.get("code") ?? "")?.[0] ?? null,
  );
  const declined = $derived(page.url.searchParams.get("error") === "access_denied");

  let copied = $state(false);

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    copied = true;
  }
</script>

<svelte:head>
  <title>{$t`Connect an app`} · Streamist</title>
</svelte:head>

<main {...style("grid min-h-svh p-6 place-items-center bg-canvas")}>
  <section
    {...style(
      "w-full max-w-connect-card p-2 select-text",
      "split:p-8 split:bg-surface split:rounded-xl split:border split:border-line split:shadow-2xl",
    )}
  >
    <div {...style("flex items-center justify-between gap-4")}>
      <p {...style("text-xs text-accent-text font-bold tracking-widest uppercase")}>
        {$t`Connect an app`}
      </p>
      <Wordmark />
    </div>
    {#if code}
      <h1 {...style("mt-3 text-2xl font-semibold")}>
        {$t`Copy this code into your terminal`}
      </h1>
      <p {...style("mt-4 text-muted")}>
        {$t`Paste it where you started signing in. It works once, for five minutes.`}
      </p>
      <div {...style("flex mt-6 items-center gap-2")}>
        <code
          {...style(
            "min-w-0 px-3 py-2 flex-1 font-mono text-sm break-all bg-raised rounded-ui-sm border border-line select-all",
          )}
        >
          {code}
        </code>
        <button
          {...style("flex-none button-icon")}
          type="button"
          aria-label={copied ? $t`Copied` : $t`Copy`}
          onclick={() => {
            void copy(code);
          }}
        >
          <span {...style(copied ? "icon-lucide--check" : "icon-lucide--copy")}></span>
        </button>
      </div>
      <p {...style("mt-4 text-sm text-muted")}>
        {$t`Never give this code to anyone. It lets them into your account.`}
      </p>
    {:else}
      <h1 {...style("mt-3 text-2xl font-semibold")}>
        {declined ? $t`You did not connect the app` : $t`There is no code to copy`}
      </h1>
      <p {...style("mt-4 text-muted")}>
        {declined
          ? $t`You can close this page and stop the command in your terminal.`
          : $t`Start again from your terminal.`}
      </p>
      <a {...style("mt-8 button-secondary button-size-lg")} href="/">
        {$t`Return to Streamist`}
      </a>
    {/if}
  </section>
</main>
