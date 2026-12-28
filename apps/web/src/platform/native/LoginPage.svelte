<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import AuthLayout from "#lib/ui/AuthLayout.svelte";
  import { scrollbar } from "#lib/ui/scrollbar.ts";
  import Wordmark from "#lib/ui/Wordmark.svelte";
  import { target } from "#platform/target";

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
      if (
        !(await invoke<boolean>("native_auth_status", {
          account: account.id,
        }))
      ) {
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

  /**
   * Navigates to the host-assigned account scope path. Each account runs in its own document and
   * replaces this page in history so navigating back does not return to account selection.
   */
  function open(path: string) {
    if (transitioning) {
      return;
    }
    transitioning = true;
    window.location.replace(path);
  }

  async function completeAndroidRedirect() {
    if (completing || target !== "android") {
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
      const path = await invoke<string | null>("native_auth_login", {
        server: server.trim(),
      });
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

<AuthLayout>
  <section {...style("grid w-full max-w-92 justify-items-center text-center")}>
    <span {...style("hidden mb-14 items-center gap-2 text-xl font-bold max-shell:inline-flex")}>
      <Wordmark />
    </span>
    <h2 {...style("mb-4 text-3xl font-semibold tracking-tight")}>
      {$t`Connect to your server`}
    </h2>
    {#if saved.length > 0}
      <!-- Scroll when many accounts are saved so the form below stays visible. The max-height snaps
           to whole rows plus half a row to signal additional scrollable items. -->
      <div
        {@attach scrollbar()}
        {...style(
          "overflow-y-auto mt-4 max-h-[calc(round(down,max(9rem,100svh-30rem),4.15625rem)+2rem)] w-full bg-raised rounded-ui-sm border border-line",
        )}
      >
        {#each saved as account (account.id)}
          <button
            {...style(
              "grid w-full px-4 py-3 gap-0.5 text-left border-line border-b -outline-offset-2 last:border-b-0 disabled:opacity-50 actionable:ah:bg-hover",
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
      </div>
    {/if}
    <form
      {...style("grid mt-6 w-full gap-3 text-left")}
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
        <p {...style("text-danger")} role="alert">
          {error}
        </p>
      {/if}
      <button {...style("mt-3 button-primary button-full")} type="submit" disabled={pending}>
        <span {...style("icon-lucide--external-link")}></span>
        {pending ? $t`Waiting for browser…` : $t`Continue in browser`}
      </button>
    </form>
  </section>
</AuthLayout>
