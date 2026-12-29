<script lang="ts">
  import { page } from "$app/state";
  import { Trans, msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { loginWithPasskey } from "#lib/auth.ts";
  import { useClient } from "#lib/client-context.svelte.ts";
  import { errorMessage, type UiMessage } from "#lib/i18n.ts";
  import { safeReturnTo } from "#lib/return-to.ts";
  import AuthLayout from "#lib/ui/AuthLayout.svelte";
  import Wordmark from "#lib/ui/Wordmark.svelte";

  const client = useClient();

  const returnTo = $derived(page.url.searchParams.get("returnTo"));

  let pending = $state(false);
  let error = $state<UiMessage | null>(null);

  // Browsers withhold the session cookie (`SameSite=Strict`) when a link in another site or app opens
  // the page, so the server sends even a signed-in user here. Requests of this page do carry it.
  onMount(async () => {
    const session = await fetch("/api/session").catch(() => null);
    if (session?.ok && !pending) {
      window.location.replace(safeReturnTo(returnTo));
    }
  });

  async function submit() {
    pending = true;
    error = null;
    try {
      await loginWithPasskey(client);
      // Use a full navigation because `returnTo` may target a server-only route (e.g. OAuth authorize).
      window.location.replace(safeReturnTo(returnTo));
    } catch (reason) {
      error = errorMessage(reason, msg`Authentication failed`);
      pending = false;
    }
  }
</script>

<svelte:head>
  <title>{$t`Sign in`} · Streamist</title>
</svelte:head>

<AuthLayout>
  <form
    {...style("grid w-full max-w-92 justify-items-center text-center")}
    onsubmit={(event) => {
      event.preventDefault();
      void submit();
    }}
  >
    {#if returnTo !== null}
      <!-- Preserves `returnTo` if the form is submitted before client scripts hydrate. -->
      <input name="returnTo" type="hidden" value={returnTo} />
    {/if}
    <span {...style("hidden mb-14 items-center gap-2 text-xl font-bold max-shell:inline-flex")}>
      <Wordmark />
    </span>
    <div {...style("mb-5 text-accent-text")}>
      <span {...style("icon-lucide--user-key text-3xl")}></span>
    </div>
    <h2 {...style("mb-3 text-3xl font-semibold tracking-tight")}>
      {$t`Welcome back`}
    </h2>
    <p>
      {$t`Use your passkey to open your library. No password needed.`}
    </p>
    {#if error}
      <p {...style("mt-4 w-full text-left text-danger")} role="alert">
        {typeof error === "string" ? error : $t(error)}
      </p>
    {/if}
    <button {...style("mt-8 button-primary button-full")} type="submit" disabled={pending}>
      <span {...style("icon-lucide--user-key text-xl")}></span>
      {pending ? $t`Waiting for passkey…` : $t`Continue with passkey`}
    </button>
    <p {...style("mt-6 text-sm text-subtle leading-relaxed")}>
      <Trans>
        To join this Streamist, open the invitation link you received. You can also host your own
        using
        <a
          {...style("underline underline-offset-2")}
          href="https://github.com/SegaraRai/streamist"
          rel="noreferrer"
          target="_blank"
        >
          Streamist on GitHub
        </a>.
      </Trans>
    </p>
  </form>
</AuthLayout>
