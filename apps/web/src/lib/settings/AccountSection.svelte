<script lang="ts">
  import {
    AUTO_LOCALE,
    LOCALES,
    LOCALE_NAME_MAP,
    localeSetting,
    resolveLocale,
  } from "@streamist/core";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import { applyLocale, localeFrom } from "#lib/i18n.ts";
  import type { SessionData } from "#lib/library/route-data.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Avatar from "#lib/ui/Avatar.svelte";
  import { usePageFeedback } from "#lib/ui/feedback.svelte.ts";

  import { updateAccount } from "./settings.ts";

  /** The session the page rendered with, until the app knows the account. */
  let {
    session,
  }: {
    session: SessionData;
  } = $props();

  const app = useApp();
  const client = app.client;
  const feedback = usePageFeedback();

  const viewer = $derived(app.user ?? session?.user ?? null);
  const accountId = $derived(viewer?.id ?? "account");

  let displayName = $state(untrack(() => session?.user.displayName ?? ""));
  /** The account's setting; instances that predate `auto` only report a language. */
  const settingOf = (user: { locale: string; localeSetting?: string | undefined }) =>
    localeSetting(user.localeSetting) ?? localeFrom(user.locale);
  let locale = $state<string>(
    untrack(() => (session?.user ? settingOf(session.user) : AUTO_LOCALE)),
  );
  let loadedUserId = $state<string | null>(null);

  // The form shows the account as the app knows it, once it does.
  $effect(() => {
    if (app.user && loadedUserId !== app.user.id) {
      loadedUserId = app.user.id;
      displayName = app.user.displayName;
    }
    locale = app.user ? settingOf(app.user) : locale;
  });

  async function save() {
    feedback.clear();
    try {
      const updated = await updateAccount(client, {
        displayName,
        locale,
      });
      const shown = updated.locale ?? resolveLocale(locale, navigator.languages);
      if (app.user) {
        app.user = {
          ...app.user,
          displayName,
          locale: shown,
          localeSetting: updated.localeSetting ?? locale,
        };
      }
      applyLocale(shown);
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
      <input {...style("form-control")} required maxlength="512" bind:value={displayName} />
    </label>
    <label {...style("form-field")}>
      {$t`Language`}
      <select {...style("form-control")} bind:value={locale}>
        <option value={AUTO_LOCALE}>{$t`Same as this device`}</option>
        {#each LOCALES as localeOption}
          <option value={localeOption}>{LOCALE_NAME_MAP[localeOption]}</option>
        {/each}
      </select>
    </label>
    <button {...style("button-secondary")} type="submit">
      {$t`Save account information`}
    </button>
  </form>

  {#if app.instanceOwner}
    <a {...style("item-row hover:bg-current/5")} href={client.href("/instance")}>
      <span {...style("item-row-icon")}>
        <span {...style("icon-lucide--users-2")}></span>
      </span>
      <span {...style("item-row-content")}>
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
