<script lang="ts">
  import { browser } from "$app/env";
  import { invalidateAll } from "$app/navigation";
  import { page } from "$app/state";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const client = app.client;

  // What went wrong, as the person can act on it: a page that is not there, one they may not
  // open, no connection, or a failure of the server.
  const kind = $derived(
    browser && !navigator.onLine
      ? "offline"
      : page.status === 404
        ? "missing"
        : page.status === 401 || page.status === 403
          ? "forbidden"
          : "failed",
  );
  // SvelteKit's own messages ("Not Found", "Internal Error") say no more than the status.
  const detail = $derived(
    page.error?.message && !["Not Found", "Internal Error"].includes(page.error.message)
      ? page.error.message
      : null,
  );
</script>

<svelte:head><title>{page.status} · Streamist</title></svelte:head>

<div {...style("grid min-h-[80svh] px-page-gutter place-items-center")}>
  <section {...style("grid max-w-notice justify-items-center gap-4 text-center")} role="alert">
    <span
      {...style(
        "grid size-16 place-items-center text-3xl bg-raised rounded-full border border-line",
        {
          missing: "text-info",
          forbidden: "text-warning",
          offline: "text-muted",
          failed: "text-danger",
        }[kind],
      )}
      aria-hidden="true"
    >
      <span
        {...style(
          {
            missing: "icon-lucide--search-x",
            forbidden: "icon-lucide--lock",
            offline: "icon-lucide--wifi-off",
            failed: "icon-lucide--circle-alert",
          }[kind],
        )}
      ></span>
    </span>
    <h1 {...style("text-2xl text-ink font-semibold tracking-tight")}>
      {{
        missing: $t`Page not found`,
        forbidden: $t`You cannot open this page`,
        offline: $t`You are offline`,
        failed: $t`Something went wrong`,
      }[kind]}
    </h1>
    <p {...style("text-muted")}>
      {{
        missing: $t`The link may be wrong, or what it showed was deleted.`,
        forbidden: $t`This profile or account does not have access to it.`,
        offline: $t`Connect to the internet and try again. Music saved offline still plays.`,
        failed: $t`The page could not be loaded. Try again in a moment.`,
      }[kind]}
    </p>
    <div {...style("flex mt-2 flex-wrap justify-center gap-2.5")}>
      {#if kind === "failed" || kind === "offline"}
        <button
          {...style("button-primary")}
          type="button"
          onclick={() => {
            void invalidateAll();
          }}
        >
          <span {...style("icon-lucide--rotate-ccw")} aria-hidden="true"></span>
          {$t`Try again`}
        </button>
      {/if}
      <button
        {...style("button-secondary")}
        type="button"
        onclick={() => {
          history.back();
        }}
      >
        {$t`Go back`}
      </button>
      <a
        {...style(kind === "failed" || kind === "offline" ? "button-secondary" : "button-primary")}
        href={client.href("/")}
      >
        {$t`Return home`}
      </a>
    </div>
    <!-- For a report: the status, and what the server said beyond it. -->
    <p {...style("mt-4 text-xs text-muted tabular-nums select-text")}>
      {detail ? $t`Error ${String(page.status)} · ${detail}` : $t`Error ${String(page.status)}`}
    </p>
  </section>
</div>
