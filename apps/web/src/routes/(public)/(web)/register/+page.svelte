<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { USERNAME_MAX_LENGTH } from "@streamist/core/text";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { ApiRequestError } from "#lib/api.ts";
  import { lookupRegistrationLink, registerPasskey, type RegistrationLink } from "#lib/auth.ts";
  import { useClient } from "#lib/client-context.svelte.ts";
  import { LocalizedError } from "#lib/i18n.ts";
  import { Task } from "#lib/loading/task.svelte.ts";
  import AuthLayout from "#lib/ui/AuthLayout.svelte";
  import Wordmark from "#lib/ui/Wordmark.svelte";

  const client = useClient();

  // Links carry the code in the fragment, so it never reaches server logs or a Referer header.
  let code = $state("");
  let link = $state<RegistrationLink | null>(null);
  let username = $state("");
  const task = new Task();

  /** Maps server rejection errors to user-facing messages for the registration page. */
  function refusal(reason: unknown): unknown {
    if (reason instanceof ApiRequestError && [403, 404].includes(reason.status)) {
      return new LocalizedError(msg`This link does not work or has expired. Ask for a new one.`);
    }
    if (reason instanceof ApiRequestError && reason.status === 409) {
      return new LocalizedError(msg`That username is already taken.`);
    }
    return reason;
  }

  async function lookup() {
    link = null;
    await task.run(
      async () => {
        try {
          link = await lookupRegistrationLink(client, code.trim());
          username = link.username ?? "";
        } catch (reason) {
          throw refusal(reason);
        }
      },
      msg`Could not check the link`,
    );
  }

  async function register() {
    await task.run(
      async () => {
        try {
          await registerPasskey(client, {
            username,
            code: code.trim(),
          });
          await goto("/", {
            replace: true,
            refreshAll: true,
          });
        } catch (reason) {
          throw refusal(reason);
        }
      },
      msg`Registration failed`,
    );
  }

  onMount(() => {
    const fromLink = new URLSearchParams(location.hash.slice(1)).get("code");
    if (fromLink) {
      code = fromLink;
      goto(new URL(page.url.pathname, location.origin), {
        replace: true,
        shallow: true,
      });
      void lookup();
    }
  });
</script>

<svelte:head>
  <title>{$t`Register`} · Streamist</title>
</svelte:head>

<AuthLayout>
  <form
    {...style("grid w-full max-w-92 justify-items-center text-center")}
    onsubmit={(event) => {
      event.preventDefault();
      if (link) {
        void register();
      } else {
        void lookup();
      }
    }}
  >
    <span {...style("hidden mb-14 items-center gap-2 text-xl font-bold max-shell:inline-flex")}>
      <Wordmark />
    </span>
    <div {...style("mb-5 text-accent-text")}>
      <span {...style("icon-lucide--user-key text-3xl")}></span>
    </div>
    <h2 {...style("mb-3 text-3xl font-semibold tracking-tight")}>
      {link?.owner ? $t`Create your library` : $t`Join this Streamist`}
    </h2>
    <p>
      {link
        ? $t`Choose a username and register a passkey. No password needed.`
        : $t`Enter the code from the link you received.`}
    </p>
    {#if link}
      <label {...style("login-field")}>
        <span>{$t`Username`}</span>
        <input
          {...style("login-control")}
          required
          maxlength={USERNAME_MAX_LENGTH}
          autocomplete="username webauthn"
          readonly={link.username !== null}
          bind:value={username}
        />
      </label>
    {:else}
      <label {...style("login-field")}>
        <span>{$t`Code`}</span>
        <input
          {...style("login-control")}
          type="password"
          required
          autocomplete="one-time-code"
          bind:value={code}
        />
      </label>
    {/if}
    {#if task.error}
      <p {...style("mt-4 w-full text-left text-danger")} role="alert">
        {typeof task.error === "string" ? task.error : $t(task.error)}
      </p>
    {/if}
    <button {...style("mt-8 button-primary button-full")} type="submit" disabled={task.running}>
      <span {...style("icon-lucide--user-key text-xl")}></span>
      {task.running ? $t`Please wait…` : link ? $t`Register passkey` : $t`Continue`}
    </button>
    <a {...style("mt-4 text-xs link-muted")} href="/login">
      {$t`Already have an account?`}
    </a>
  </form>
</AuthLayout>
