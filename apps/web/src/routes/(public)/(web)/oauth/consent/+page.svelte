<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import type { MessageDescriptor } from "@lingui/core";
  import { msg, t, Trans } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  interface RequestDetails {
    client: { id: string; name: string; platform: string };
    scope: string;
  }

  let details = $state<RequestDetails | null>(null);
  let error = $state<MessageDescriptor | null>(null);
  let allowEdits = $state(false);
  const isMcp = $derived(details?.client.id === "streamist-mcp-http");
  let pending = $state(false);
  const requestToken = $derived(page.url.searchParams.get("request"));

  function authorizationError(status: number) {
    switch (status) {
      case 401:
        return msg`Your session has expired. Sign in again.`;
      case 404:
        return msg`Authorization request expired.`;
      case 409:
        return msg`This authorization request has already been completed.`;
      default:
        return msg`Authorization could not be completed.`;
    }
  }

  onMount(async () => {
    if (!requestToken) {
      error = msg`Authorization request is missing.`;
      return;
    }
    try {
      const response = await fetch(`/oauth/request/${encodeURIComponent(requestToken)}`, {
        credentials: "include",
      });
      const body = (await response.json().catch(() => null)) as {
        data?: RequestDetails;
      } | null;
      if (!response.ok || !body?.data) {
        error = authorizationError(response.status);
        return;
      }
      details = body.data;
    } catch {
      error = msg`Authorization could not be completed.`;
    }
  });

  async function decide(accept: boolean) {
    if (!requestToken || pending) {
      return;
    }
    pending = true;
    error = null;
    try {
      const response = await fetch(`/oauth/request/${encodeURIComponent(requestToken)}/decision`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accept, readOnly: isMcp && !allowEdits }),
      });
      const body = (await response.json().catch(() => null)) as {
        data?: { redirectTo?: string };
      } | null;
      if (!response.ok || !body?.data?.redirectTo) {
        error = authorizationError(response.status);
        pending = false;
        return;
      }
      window.location.assign(body.data.redirectTo);
    } catch {
      error = msg`Authorization could not be completed.`;
      pending = false;
    }
  }
</script>

<svelte:head><title>{$t`Authorize`} · Streamist</title></svelte:head>

<main {...style("grid min-h-svh p-6 place-items-center bg-canvas")}>
  <section {...style("w-full max-w-lg p-8 bg-surface rounded-3xl border border-line shadow-2xl")}>
    <div
      {...style("grid mb-6 size-14 place-items-center text-accent-text bg-current/10 rounded-full")}
    >
      <span {...style("icon-lucide--smartphone text-2xl")}></span>
    </div>
    <p {...style("text-accent-text text-xs font-bold tracking-widest uppercase")}>
      {$t`App authorization`}
    </p>
    {#if details}
      <h1 {...style("mt-3 text-3xl font-semibold tracking-tight")}>
        <Trans>
          Connect <strong>{details.client.name}</strong>?
        </Trans>
      </h1>
      {#if isMcp}
        <p {...style("mt-4 text-muted leading-relaxed")}>
          {$t`This agent can read your library and import history.`}
        </p>
        {#if details.scope.split(" ").includes("library:write")}
          <label {...style("flex mt-6 items-center gap-3")}>
            <input type="checkbox" disabled={pending} bind:checked={allowEdits} />
            {$t`Allow changes, including uploads and deletions`}
          </label>
        {/if}
      {:else}
        <p {...style("mt-4 text-muted leading-relaxed")}>
          {$t`This app can read, play, and edit your library and upload files.`}
        </p>
      {/if}
      {#if error}
        <p role="alert" {...style("mt-4 text-danger")}>
          {$t(error)}
        </p>
      {/if}
      <div {...style("grid mt-8 grid-cols-2 gap-3")}>
        <button
          {...style("button-secondary button-size-lg")}
          type="button"
          disabled={pending}
          onclick={() => void decide(false)}
        >
          {$t`Cancel`}
        </button>
        <button
          {...style("button-primary button-size-lg")}
          type="button"
          disabled={pending}
          onclick={() => void decide(true)}
        >
          {pending ? $t`Connecting…` : $t`Connect`}
        </button>
      </div>
    {:else if error}
      <h1 {...style("mt-3 text-2xl font-semibold")}>
        {$t`Authorization unavailable`}
      </h1>
      <p {...style("mt-4 text-danger")}>
        {$t(error)}
      </p>
      <button
        {...style("mt-8 button-secondary button-size-lg")}
        type="button"
        onclick={() => {
          void goto("/");
        }}
      >
        {$t`Return to Streamist`}
      </button>
    {:else}
      <p {...style("mt-4 text-muted")}>
        {$t`Loading authorization request…`}
      </p>
    {/if}
  </section>
</main>
