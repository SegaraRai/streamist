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

{#snippet permissionText(scope: string, badge: string | null)}
  {@const permission = permissions[scope]}
  <span {...style("grid min-w-0 flex-1 gap-x-4 gap-y-0.5 sm:grid-cols-[12rem_minmax(0,1fr)]")}>
    <span {...style("flex flex-wrap items-baseline gap-x-2 text-sm font-medium")}>
      {permission ? $t(permission.label) : scope}
      {#if badge}
        <span {...style("font-normal text-muted text-xs")}>
          {badge}
        </span>
      {/if}
    </span>
    {#if permission}
      <span {...style("text-muted text-xs/5")}>
        {$t(permission.description)}
      </span>
    {/if}
  </span>
{/snippet}

<main {...style("grid min-h-svh p-6 place-items-center bg-canvas")}>
  <section
    {...style(
      "w-full max-w-2xl p-2 select-text",
      "sm:p-8 sm:bg-surface sm:rounded-xl sm:border sm:border-line sm:shadow-2xl",
    )}
  >
    <div {...style("flex items-center justify-between gap-4")}>
      <p {...style("text-accent-text text-xs font-bold tracking-widest uppercase")}>
        {$t`Connect an app`}
      </p>
      <Wordmark />
    </div>
    {#if details}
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
        <p {...style("mt-2 text-muted text-sm")}>
          {#if details.redirect.local}
            {$t`This app runs on your computer. Connect it if you just started it.`}
          {:else}
            {$t`Make sure this is the app you want to connect.`}
          {/if}
        </p>
      {/if}
      <p {...style("mt-4 text-muted text-sm")}>
        {details.optional.length > 0
          ? $t`Choose what this app can do. You can disconnect it in Settings at any time.`
          : $t`This app needs to do the following. You can disconnect it in Settings at any time.`}
      </p>
      <ul {...style("overflow-hidden mt-4 rounded-ui-sm border border-line")}>
        {#each details.required as scope (scope)}
          <li {...style("not-first:border-line not-first:border-t")}>
            <div {...style("flex px-3 py-2 items-start gap-3")}>
              <span {...style("icon-lucide--check mt-0.5 flex-none text-accent-text")}></span>
              {@render permissionText(scope, details.optional.length > 0 ? $t`Required` : null)}
            </div>
          </li>
        {/each}
        {#each details.optional as scope (scope)}
          <li {...style("not-first:border-line not-first:border-t")}>
            <label {...style("flex px-3 py-2 items-start gap-3 cursor-pointer hover:bg-current/5")}>
              <input
                {...style("mt-0.5 flex-none")}
                type="checkbox"
                value={scope}
                disabled={pending}
                checked={chosen.includes(scope)}
                onchange={(event) => {
                  choose(scope, event.currentTarget.checked);
                }}
              />
              {@render permissionText(scope, null)}
            </label>
          </li>
        {/each}
      </ul>
      <label {...style("mt-5 form-field")}>
        {$t`Name`}
        <input
          {...style("form-control")}
          autocomplete="off"
          maxlength="80"
          disabled={pending}
          placeholder={details.client.name}
          bind:value={name}
        />
        <small {...style("font-normal text-muted text-xs")}>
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
      <p {...style("mt-4 text-danger")} role="alert">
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
