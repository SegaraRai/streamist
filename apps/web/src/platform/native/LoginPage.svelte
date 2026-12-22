<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { accounts, openAccount, type Account } from "./client.ts";

  let server = $state("");
  let saved = $state<Account[]>([]);

  let pending = $state(false);
  let error = $state<string | null>(null);
  let completing = false;
  let transitioning = false;

  async function choose(account: Account) {
    pending = true;
    error = null;
    try {
      if (!(await invoke<boolean>("native_auth_status", { account: account.id }))) {
        server = account.origin;
        await connect();
        return;
      }
      open(await openAccount(account.id, account.profileId));
    } catch (reason) {
      pending = false;
      error = String(reason);
    }
  }

  /** Opens the scope the host named. Each account starts in a document of its own. */
  function open(path: string) {
    if (transitioning) {
      return;
    }
    transitioning = true;
    window.location.assign(path);
  }

  async function completeAndroidRedirect() {
    if (completing || !/Android/u.test(navigator.userAgent)) {
      return;
    }
    completing = true;
    try {
      const path = await invoke<string | null>("native_auth_complete_redirect");
      if (path) {
        pending = false;
        open(path);
      }
    } catch (reason) {
      pending = false;
      error = String(reason);
    } finally {
      completing = false;
    }
  }

  onMount(() => {
    void accounts()
      .then((data) => {
        saved = data.accounts;
      })
      .catch((reason: unknown) => {
        error = String(reason);
      });
    let dispose: (() => void) | undefined;
    void listen<string | null>("native-auth://complete", (event) => {
      if (event.payload) {
        pending = false;
        error = event.payload;
      } else {
        void completeAndroidRedirect();
      }
    }).then((unlisten) => (dispose = unlisten));
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void completeAndroidRedirect();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const redirectPoll = window.setInterval(() => void completeAndroidRedirect(), 1000);
    void completeAndroidRedirect();
    return () => {
      dispose?.();
      window.clearInterval(redirectPoll);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  });

  async function connect() {
    pending = true;
    error = null;
    try {
      // Windows completes in this command. Android completes through the registered
      // application callback above.
      const path = await invoke<string | null>("native_auth_login", { server: server.trim() });
      if (path) {
        open(path);
      }
    } catch (reason) {
      pending = false;
      error = String(reason);
    }
  }
</script>

<svelte:head><title>{$t`Connect`} · Streamist</title></svelte:head>

<main {...style("grid min-h-svh p-8 place-items-center bg-canvas")}>
  <section {...style("grid w-full max-w-md justify-items-center text-center")}>
    <div {...style("grid mb-8 size-20 place-items-center text-accent-ink bg-accent rounded-full")}>
      <span {...style("icon-lucide--disc-3 text-4xl")}></span>
    </div>
    <h1 {...style("text-4xl font-semibold tracking-tight")}>
      {$t`Connect Streamist`}
    </h1>
    {#each saved as account (account.id)}
      <button
        {...style(
          "grid mt-4 w-full px-4 py-3 gap-0.5 text-left bg-raised rounded-ui-sm border border-line disabled:opacity-50 actionable:ah:bg-hover",
        )}
        type="button"
        disabled={pending}
        onclick={() => {
          void choose(account);
        }}
      >
        <strong {...style("truncate")}>
          {account.displayName}
        </strong>
        <span {...style("flex min-w-0 justify-between gap-4 text-sm text-muted")}>
          <span {...style("truncate")}>
            @{account.username}
          </span>
          <span {...style("truncate")}>
            {new URL(account.origin).host}
          </span>
        </span>
      </button>
    {/each}
    <form
      {...style("grid mt-8 w-full gap-3 text-left")}
      onsubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      <label {...style("form-field")}>
        {$t`Server URL`}
        <input
          {...style("form-control")}
          type="text"
          inputmode="url"
          autocapitalize="off"
          spellcheck="false"
          required
          placeholder="streamist.example.com"
          autocomplete="url"
          disabled={pending}
          bind:value={server}
        />
      </label>
      {#if error}
        <p {...style("mt-5 text-danger")} role="alert">
          {error}
        </p>
      {/if}
      <button
        {...style(
          "inline-flex mt-8 min-h-12 w-full px-6 items-center justify-center gap-2 text-accent-ink font-semibold bg-accent rounded-full disabled:opacity-50",
        )}
        type="submit"
        disabled={pending}
      >
        <span {...style("icon-lucide--external-link")}></span>
        {pending ? $t`Waiting for browser…` : $t`Continue in browser`}
      </button>
    </form>
  </section>
</main>
