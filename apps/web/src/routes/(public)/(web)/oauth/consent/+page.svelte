<script lang="ts">
  import { page } from "$app/state";
  import { GRANT_NAME_MAX_LENGTH } from "@streamist/core";
  import { Trans, msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import {
    connectApp,
    getAuthorizationRequest,
    refuseApp,
    type AuthorizationAnswer,
  } from "#lib/oauth/authorization-request.remote.ts";
  import PermissionChoices from "#lib/oauth/PermissionChoices.svelte";
  import Wordmark from "#lib/ui/Wordmark.svelte";

  const requestToken = $derived(page.url.searchParams.get("request"));
  const request = $derived(requestToken ? await getAuthorizationRequest(requestToken) : null);
  const details = $derived(request?.details ?? null);

  const redirectTo = $derived(connectApp.result?.redirectTo ?? refuseApp.result?.redirectTo);
  const failure = $derived(
    [connectApp.result, refuseApp.result].find((result) => result?.redirectTo === null),
  );
  const pending = $derived(connectApp.pending + refuseApp.pending > 0);

  let unreachable = $state(false);
  const error = $derived.by(() => {
    if (!request) {
      return msg`Open this page from the app you want to connect.`;
    }
    if (!request.details) {
      return authorizationError(request.status);
    }
    if (pending) {
      return null;
    }
    if (unreachable) {
      return authorizationError(0);
    }
    return failure?.redirectTo === null ? authorizationError(failure.status) : null;
  });

  // Sent without scripts, a refused answer renders the page again: it keeps what was chosen.
  const kept = untrack(() =>
    connectApp.result?.redirectTo === null ? connectApp.result : undefined,
  );
  let chosen = $state<string[]>(untrack(() => [...(kept?.scopes ?? details?.suggested ?? [])]));
  let name = $state(untrack(() => kept?.name ?? details?.deviceName ?? ""));

  function getPlatformType(platform: string): "CLI" | "MCP" | "Windows" | "Android" | "Other" {
    switch (platform.toLowerCase()) {
      case "cli":
        return "CLI";
      case "mcp":
        return "MCP";
      case "windows":
        return "Windows";
      case "android":
        return "Android";
      default:
        return "Other";
    }
  }

  function authorizationError(status: number) {
    switch (status) {
      case 401:
        return msg`Your session has expired. Sign in again.`;
      case 404:
        return msg`This page has expired. Start again from the app.`;
      case 409:
        return msg`You already answered this request. To connect again, start from the app.`;
      default:
        return msg`Could not connect the app. Try again.`;
    }
  }

  /** Sends an answer, then the person back to the app. */
  async function answer(form: {
    submit: () => { updates: () => Promise<boolean> };
    readonly result: AuthorizationAnswer | undefined;
  }) {
    unreachable = false;
    try {
      // Without updates: the answered request can no longer be read.
      await form.submit().updates();
      if (form.result?.redirectTo) {
        window.location.assign(form.result.redirectTo);
      }
    } catch {
      unreachable = true;
    }
  }
</script>

<svelte:head>
  <title>{$t`Connect an app`} · Streamist</title>
  {#if redirectTo}
    <!-- With scripts the page opens the address itself; doing both would use its code twice. -->
    <noscript><meta http-equiv="refresh" content={`0;url=${redirectTo}`} /></noscript>
  {/if}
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
    {#if redirectTo}
      <h1 {...style("mt-3 text-2xl font-semibold")}>
        {$t`Return to the app`}
      </h1>
      <p {...style("mt-4 text-muted")}>
        {$t`If the app does not open by itself, use the button below.`}
      </p>
      <a
        {...style("mt-8 button-primary button-size-lg")}
        data-sveltekit-reload
        href={redirectTo}
        rel="external"
      >
        {$t`Return to the app`}
      </a>
    {:else if details}
      <div {...style("flex mt-5 items-center gap-4")}>
        <span
          {...style(
            "grid size-11 flex-none place-items-center text-accent-text bg-current/10 rounded-full",
          )}
        >
          <span
            {...style(
              "text-xl",
              {
                CLI: "icon-lucide--terminal",
                MCP: "icon-lucide--server",
                Windows: "icon-lucide--laptop",
                Android: "icon-lucide--smartphone",
                Other: "icon-lucide--monitor-speaker",
              }[getPlatformType(details.client.platform)],
            )}
          ></span>
        </span>
        <h1 {...style("min-w-0 text-2xl font-semibold tracking-tight")}>
          <Trans>
            Connect <strong>{details.client.name}</strong>?
          </Trans>
        </h1>
      </div>
      {#if details.client.host}
        <dl {...style("grid mt-4 grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm")}>
          <dt {...style("text-muted")}>
            {$t`Published by`}
          </dt>
          <dd {...style("font-mono break-all")}>
            {details.client.host}
          </dd>
          <dt {...style("text-muted")}>
            {$t`Returns to`}
          </dt>
          <dd {...style("font-mono break-all")}>
            {details.redirect.host}
          </dd>
        </dl>
        <p {...style("mt-2 text-sm text-muted")}>
          {#if details.redirect.local}
            {$t`This app runs on your computer. Connect it if you just started it.`}
          {:else}
            {$t`Make sure this is the app you want to connect.`}
          {/if}
        </p>
      {/if}
      <p {...style("mt-4 text-sm text-muted")}>
        {details.optional.length > 0
          ? $t`Choose what this app can do. You can change this or disconnect it in Settings at any time.`
          : details.client.platform === "CLI" || details.client.platform === "MCP"
            ? $t`This app needs to do the following. You can allow more or disconnect it in Settings at any time.`
            : $t`This app needs to do the following. You can disconnect it in Settings at any time.`}
      </p>
      <form id="connect-app" {...connectApp.enhance(answer)}>
        <input {...connectApp.fields.request.as("hidden", requestToken ?? "")} />
        <div {...style("mt-4")}>
          <PermissionChoices
            required={details.required}
            optional={details.optional}
            name={(scope) => connectApp.fields.scopes.as("checkbox", scope).name}
            disabled={pending}
            bind:chosen
          />
        </div>
        <label {...style("mt-5 form-field")}>
          {$t`Name`}
          <input
            {...style("form-control")}
            name={connectApp.fields.name.as("text").name}
            autocomplete="off"
            maxlength={GRANT_NAME_MAX_LENGTH}
            disabled={pending}
            placeholder={details.client.name}
            bind:value={name}
          />
          <small {...style("font-normal text-xs text-muted")}>
            {$t`Helps you recognize it in Settings, for example “Work PC”.`}
          </small>
        </label>
        {#if error}
          <p role="alert" {...style("mt-4 text-danger")}>
            {$t(error)}
          </p>
        {/if}
        <div {...style("grid mt-6 grid-cols-2 gap-3")}>
          <button
            {...style("button-secondary button-size-lg")}
            type="submit"
            form="refuse-app"
            disabled={pending}
          >
            {$t`Cancel`}
          </button>
          <button
            {...style("button-primary button-size-lg")}
            type="submit"
            disabled={pending || (details.required.length === 0 && chosen.length === 0)}
          >
            {pending ? $t`Connecting…` : $t`Connect app`}
          </button>
        </div>
      </form>
      <!-- A form of its own, so that Enter in the form above connects instead of cancelling. -->
      <form id="refuse-app" {...refuseApp.enhance(answer)}>
        <input {...refuseApp.fields.request.as("hidden", requestToken ?? "")} />
      </form>
    {:else}
      <h1 {...style("mt-3 text-2xl font-semibold")}>
        {$t`This app can't be connected`}
      </h1>
      {#if error}
        <p {...style("mt-4 text-danger")} role="alert">
          {$t(error)}
        </p>
      {/if}
      <a {...style("mt-8 button-secondary button-size-lg")} href="/">
        {$t`Return to Streamist`}
      </a>
    {/if}
  </section>
</main>
