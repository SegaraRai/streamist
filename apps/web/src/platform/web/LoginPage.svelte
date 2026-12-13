<script lang="ts">
  import { browser } from "$app/env";
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { msg, t, Trans } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { loginWithPasskey, registerPasskey } from "#lib/auth.ts";
  import { useClient } from "#lib/client-context.svelte.ts";
  import { errorMessage, type UiMessage } from "#lib/i18n.ts";
  import { storedLocale } from "#lib/i18n.ts";
  import Wordmark from "#lib/ui/Wordmark.svelte";

  const client = useClient();

  let username = $state("");
  let displayName = $state("");
  let bootstrapToken = $state("");
  let registering = $state(false);
  let pending = $state(false);
  let error = $state<UiMessage | null>(null);
  const locale = $derived(browser ? storedLocale() : "ja");

  async function submit() {
    pending = true;
    error = null;
    try {
      if (registering) {
        await registerPasskey(client, {
          username,
          displayName,
          bootstrapToken,
        });
      } else {
        await loginWithPasskey(client, username);
      }
      const requested = page.url.searchParams.get("returnTo");
      await goto(requested?.startsWith("/") ? requested : "/", {
        replaceState: true,
        invalidateAll: true,
      });
    } catch (reason) {
      error = errorMessage(reason, msg`Authentication failed`);
    } finally {
      pending = false;
    }
  }
</script>

<svelte:head><title>{$t`Sign in`} · Streamist</title></svelte:head>

<main {...style("grid min-h-svh grid-cols-[1.15fr_0.85fr] max-shell:grid-cols-1")}>
  <section
    {...style(
      "relative flex overflow-hidden p-login-hero flex-col justify-between text-white bg-login-canvas max-shell:hidden",
    )}
  >
    <div
      aria-hidden="true"
      {...style("absolute inset-x-0 top-[24%] flex h-48 items-center -rotate-12 login-bar-track")}
    >
      {#each Array.from({ length: 64 }) as _, i}
        <span
          {...style("h-(--height) flex-1 bg-login-bar", {
            "--height": `${12 + 86 * Math.abs(Math.sin(i * 0.36) * Math.cos(i * 0.15))}%`,
          })}
        ></span>
      {/each}
    </div>
    <div {...style("z-1 flex items-center gap-2.5 text-xl font-bold")}>
      <Wordmark />
    </div>
    <div {...style("z-1 max-w-2xl")}>
      <span {...style("section-eyebrow")}>
        {$t`Your music. Still yours.`}
      </span>
      <h1 {...style("text-[clamp(3rem,6vw,6.5rem)]/[0.95] font-semibold tracking-[-0.055em]")}>
        {$t`A quiet home for everything you listen to.`}
      </h1>
      <p {...style("mt-6 max-w-xl text-lg text-white/70 leading-relaxed")}>
        {$t`Private, lossless, and available wherever you happen to be.`}
      </p>
    </div>
  </section>
  <section {...style("grid p-8 place-items-center bg-canvas")}>
    <form
      {...style("grid w-full max-w-92 justify-items-center text-center")}
      onsubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <span {...style("hidden mb-14 items-center gap-2 text-xl font-bold max-shell:inline-flex")}>
        <Wordmark />
      </span>
      <div {...style("mb-5 text-accent-text")}>
        <span {...style("icon-lucide--user-key text-3xl")}></span>
      </div>
      <h2 {...style("mb-3 text-3xl font-semibold tracking-tight")}>
        {registering ? $t`Create your library` : $t`Welcome back`}
      </h2>
      <p>
        {registering
          ? $t`Enter your invitation or setup code to register a passkey.`
          : $t`Use your passkey to open your library. No password needed.`}
      </p>
      <label {...style("login-field")}>
        <span>{$t`Username`}</span>
        <input
          {...style("login-control")}
          required
          autocomplete="username webauthn"
          bind:value={username}
        />
      </label>
      {#if registering}
        <label {...style("login-field")}>
          <span>{$t`Display name`}</span>
          <input
            {...style("login-control")}
            required
            autocomplete="name"
            bind:value={displayName}
          />
        </label>
        <label {...style("login-field")}>
          <span>{$t`Invitation or setup code`}</span>
          <input
            {...style("login-control")}
            type="password"
            required
            autocomplete="one-time-code"
            bind:value={bootstrapToken}
          />
        </label>
      {/if}
      {#if error}
        <p {...style("mt-4 w-full text-left text-danger")} role="alert">
          {typeof error === "string" ? error : $t(error)}
        </p>
      {/if}
      <button {...style("mt-8 button-primary button-full")} type="submit" disabled={pending}>
        <span {...style("icon-lucide--user-key text-xl")}></span>
        {pending
          ? $t`Waiting for passkey…`
          : registering
            ? $t`Register passkey`
            : $t`Continue with passkey`}
      </button>
      {#if !registering}
        <p {...style("mt-6 text-sm text-subtle leading-relaxed")}>
          <Trans>
            You need an invitation to join this server. You can also host your own server using
            <a
              {...style("underline underline-offset-2")}
              href="https://github.com/SegaraRai/streamist"
              rel="noreferrer"
              target="_blank">Streamist on GitHub</a
            >.
          </Trans>
        </p>
      {/if}
      <button
        {...style("mt-4 text-xs bg-transparent link-muted")}
        type="button"
        onclick={() => {
          registering = !registering;
          error = null;
          bootstrapToken = "";
        }}
      >
        {registering ? $t`Already have an account?` : $t`Register with a code`}
      </button>
    </form>
  </section>
</main>
