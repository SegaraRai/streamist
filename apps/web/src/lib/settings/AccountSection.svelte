<script lang="ts">
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import { applyLocale, storedLocale } from "#lib/i18n.ts";
  import type { SessionData } from "#lib/library/route-data.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Avatar from "#lib/ui/Avatar.svelte";
  import { usePageFeedback } from "#lib/ui/feedback.svelte.ts";

  import { updateAccount } from "./settings.ts";

  /** The session the page rendered with, until the app knows the account. */
  let { session }: { session: SessionData } = $props();

  const app = useApp();
  const client = app.client;
  const feedback = usePageFeedback();

  const viewer = $derived(app.user ?? session?.user ?? null);
  const accountId = $derived(
    app.library.source === "fixture" ? `fixture:${app.fixtureProfile}` : (viewer?.id ?? "account"),
  );

  let displayName = $state(untrack(() => session?.user.displayName ?? ""));
  let locale = $state(
    untrack(() => session?.user.locale ?? (storedLocale() === "ja" ? "ja-JP" : "en")),
  );
  let loadedUserId = $state<string | null>(null);

  // The form shows the account as the app knows it, once it does.
  $effect(() => {
    if (app.user && loadedUserId !== app.user.id) {
      loadedUserId = app.user.id;
      displayName = app.user.displayName;
    }
    locale = app.user?.locale ?? locale;
  });

  async function save() {
    feedback.clear();
    try {
      if (app.library.source !== "fixture") {
        await updateAccount(client, {
          displayName,
          locale,
        });
      }
      if (app.user) {
        app.user = {
          ...app.user,
          displayName,
          locale,
        };
      }
      applyLocale(locale);
      feedback.succeed(msg`Account updated`);
    } catch {
      feedback.fail();
    }
  }
</script>

<section {...style("select-text settings-card")}>
  <header {...style("flex px-1 py-5 items-center gap-4")}>
    <Avatar {...style("size-15")} id={accountId} />
    <div {...style("flex-1")}>
      <h2>
        {viewer?.displayName ?? $t`Streamist user`}
      </h2>
      <p {...style("item-row-description")}>
        @{viewer?.username}
      </p>
    </div>
  </header>
  <form
    {...style("grid px-1 pb-5 items-end gap-4 sm:grid-cols-[1fr_1fr_auto]")}
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <label {...style("form-field")}>
      {$t`Display name`}
      <input
        {...style("form-control")}
        required
        maxlength="512"
        placeholder={app.library.source === "fixture" ? $t`Local preview` : undefined}
        bind:value={displayName}
      />
    </label>
    <label {...style("form-field")}>
      {$t`Language`}
      <select {...style("form-control")} bind:value={locale}>
        <option value="ja-JP">日本語</option>
        <option value="en">English</option>
      </select>
    </label>
    <button {...style("button-secondary")} type="submit">
      {$t`Save account information`}
    </button>
  </form>

  {#if app.instanceOwner}
    <a
      {...style(
        "flex p-5 items-center gap-3 border-line border-t select-none hover:bg-current/5 focus-visible:-outline-offset-2",
      )}
      href={client.href("/instance")}
    >
      <span {...style("icon-lucide--users flex-none text-lg text-muted")}></span>
      <span {...style("flex-1")}>
        <strong>
          {$t`Members and invitations`}
        </strong>
        <span {...style("block item-row-description")}>
          {$t`See who uses this Streamist and invite someone new.`}
        </span>
      </span>
      <span {...style("text-muted button-icon-shape")}>
        <span {...style("icon-lucide--chevron-right")}></span>
      </span>
    </a>
  {/if}
</section>
