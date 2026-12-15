<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import type { MessageDescriptor } from "@lingui/core";
  import { isScope, withImplied } from "@streamist/core";
  import { msg, t, Trans } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { fixturesEnabled } from "#lib/api.ts";
  import { permissions } from "#lib/oauth/permissions.ts";
  import Wordmark from "#lib/ui/Wordmark.svelte";

  interface RequestDetails {
    client: {
      id: string;
      name: string;
      platform: string;
      /**
       * The host of the URL a third-party MCP client named itself by. Streamist fetched its
       * metadata from there; the name is only what the client says about itself.
       */
      host: string | null;
    };
    /** Where the code goes; `local` when only a program on this computer receives it. */
    redirect: {
      host: string;
      local: boolean;
    };
    scope: string;
    /** Granted with any acceptance: what the app cannot work without. */
    required: string[];
    /** What the account holder chooses whether to grant, and which start checked. */
    optional: string[];
    suggested: string[];
  }

  let details = $state<RequestDetails | null>(null);
  let error = $state<MessageDescriptor | null>(null);
  let chosen = $state<string[]>([]);
  let name = $state("");

  /** A scope keeps what it implies checked, and unchecking that unchecks the scope too. */
  function choose(scope: string, checked: boolean) {
    const current = chosen.filter(isScope);
    const next = new Set<string>(
      checked
        ? withImplied([...current, scope].filter(isScope))
        : current.filter((held) => !withImplied([held]).some((implied) => implied === scope)),
    );
    chosen = details?.optional.filter((candidate) => next.has(candidate)) ?? [];
  }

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

  let pending = $state(false);
  const requestToken = $derived(page.url.searchParams.get("request"));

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

  onMount(async () => {
    if (!requestToken) {
      error = msg`Open this page from the app you want to connect.`;
      return;
    }
    if (fixturesEnabled) {
      // Fixture builds have no API; preview scenarios name canned requests.
      const fixture = (await import("#preview")).fixtureAuthorizationRequest(requestToken);
      if (!fixture) {
        error = authorizationError(404);
        return;
      }
      details = fixture;
      chosen = [...fixture.suggested];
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
      chosen = [...body.data.suggested];
    } catch {
      error = msg`Could not connect the app. Try again.`;
    }
  });

  async function decide(accept: boolean) {
    if (!requestToken || pending) {
      return;
    }
    if (fixturesEnabled) {
      await goto("/preview");
      return;
    }
    pending = true;
    error = null;
    try {
      const response = await fetch(`/oauth/request/${encodeURIComponent(requestToken)}/decision`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accept,
          scopes: chosen,
          name: name.trim() || null,
        }),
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
      error = msg`Could not connect the app. Try again.`;
      pending = false;
    }
  }
</script>

<svelte:head><title>{$t`Connect an app`} · Streamist</title></svelte:head>

{#snippet permissionText(scope: string, required: boolean)}
  {@const permission = permissions[scope]}
  <span {...style("grid gap-0.5")}>
    <span {...style("flex items-center gap-2 font-medium")}>
      {permission ? $t(permission.label) : scope}
      {#if required}
        <span {...style("font-normal text-muted text-xs")}>
          {$t`Required`}
        </span>
      {/if}
    </span>
    {#if permission}
      <span {...style("text-muted text-sm")}>
        {$t(permission.description)}
      </span>
    {/if}
  </span>
{/snippet}

<main {...style("grid min-h-svh p-6 place-items-center bg-canvas")}>
  <section
    {...style(
      "w-full max-w-xl p-4",
      "sm:p-8 sm:bg-surface sm:rounded-xl sm:border sm:border-line sm:shadow-2xl",
    )}
  >
    <div {...style("flex w-full justify-between")}>
      <div
        {...style(
          "grid mb-6 size-14 place-items-center text-accent-text bg-current/10 rounded-full",
        )}
      >
        <span
          {...style(
            "text-2xl",
            {
              CLI: "icon-lucide--terminal",
              MCP: "icon-lucide--server",
              Windows: "icon-lucide--laptop",
              Android: "icon-lucide--smartphone",
              Other: "icon-lucide--monitor-speaker",
            }[getPlatformType(details?.client.platform ?? "Other")],
          )}
        ></span>
      </div>
      <Wordmark />
    </div>
    <p {...style("text-accent-text text-xs font-bold tracking-widest uppercase")}>
      {$t`Connect an app`}
    </p>
    {#if details}
      <h1 {...style("mt-3 text-3xl font-semibold tracking-tight")}>
        <Trans>
          Connect <strong>{details.client.name}</strong>?
        </Trans>
      </h1>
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
        <p {...style("mt-2 text-muted text-sm")}>
          {#if details.redirect.local}
            {$t`This app runs on your computer. Connect it if you just started it.`}
          {:else}
            {$t`Make sure this is the app you want to connect.`}
          {/if}
        </p>
      {/if}
      <p {...style("mt-4 text-muted leading-relaxed")}>
        {details.optional.length > 0
          ? $t`Choose what this app can do. You can disconnect it in Settings at any time.`
          : $t`This app needs to do the following. You can disconnect it in Settings at any time.`}
      </p>
      <ul {...style("grid mt-6 gap-2")}>
        {#each details.required as scope (scope)}
          <li>
            <div {...style("flex p-3 items-start gap-3 rounded-ui-sm border border-line")}>
              <span {...style("icon-lucide--check mt-1 text-accent-text")}></span>
              {@render permissionText(scope, true)}
            </div>
          </li>
        {/each}
        {#each details.optional as scope (scope)}
          <li>
            <label
              {...style(
                "flex p-3 items-start gap-3 rounded-ui-sm border border-line cursor-pointer hover:bg-current/5",
              )}
            >
              <input
                {...style("mt-1")}
                type="checkbox"
                value={scope}
                disabled={pending}
                checked={chosen.includes(scope)}
                onchange={(event) => {
                  choose(scope, event.currentTarget.checked);
                }}
              />
              {@render permissionText(scope, false)}
            </label>
          </li>
        {/each}
      </ul>
      <label {...style("mt-6 form-field")}>
        {$t`Name`}
        <input
          {...style("form-control")}
          autocomplete="off"
          maxlength="80"
          disabled={pending}
          placeholder={details.client.name}
          bind:value={name}
        />
        <small {...style("font-normal text-muted text-sm")}>
          {$t`Helps you recognize it in Settings, for example “Work PC”.`}
        </small>
      </label>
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
          onclick={() => {
            void decide(false);
          }}
        >
          {$t`Cancel`}
        </button>
        <button
          {...style("button-primary button-size-lg")}
          type="button"
          disabled={pending || (details.required.length === 0 && chosen.length === 0)}
          onclick={() => {
            void decide(true);
          }}
        >
          {pending ? $t`Connecting…` : $t`Connect app`}
        </button>
      </div>
    {:else if error}
      <h1 {...style("mt-3 text-2xl font-semibold")}>
        {$t`This app can't be connected`}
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
        {$t`Loading…`}
      </p>
    {/if}
  </section>
</main>
