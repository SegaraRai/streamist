<script lang="ts">
  import { goto } from "$app/navigation";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import AboutSection from "#lib/about/AboutSection.svelte";
  import ConnectAgent from "#lib/agents/ConnectAgent.svelte";
  import { dateDisplay } from "#lib/dates.ts";
  import { failureOf } from "#lib/loading/load.ts";
  import { Loaded } from "#lib/loading/loaded.svelte.ts";
  import AccountSection from "#lib/settings/AccountSection.svelte";
  import ConnectedAppsSection from "#lib/settings/ConnectedAppsSection.svelte";
  import DeviceSection from "#lib/settings/DeviceSection.svelte";
  import LibrarySection from "#lib/settings/LibrarySection.svelte";
  import OfflineSection from "#lib/settings/OfflineSection.svelte";
  import PasskeysSection from "#lib/settings/PasskeysSection.svelte";
  import PolicySection from "#lib/settings/PolicySection.svelte";
  import {
    getGrants,
    getPasskeys,
    getSessions,
    getUsage,
    type AccountGrant,
    type AccountPasskey,
    type AccountSession,
    type AccountUsage,
  } from "#lib/settings/settings.ts";
  import SettingsSection from "#lib/settings/SettingsSection.svelte";
  import { getSignins } from "#lib/settings/signins.remote.ts";
  import SigninsSection from "#lib/settings/SigninsSection.svelte";
  import SignOutActions from "#lib/settings/SignOutActions.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import TagManager from "#lib/tags/TagManager.svelte";
  import { PageFeedback, setPageFeedback } from "#lib/ui/feedback.svelte.ts";
  import FeedbackBanner from "#lib/ui/FeedbackBanner.svelte";

  const app = useApp();
  const client = app.client;
  const feedback = setPageFeedback(new PageFeedback());

  const dates = $derived(dateDisplay(app.user?.locale, app.timeZone));

  // Account sessions, usage, passkeys, and grants loaded on SSR and refreshed on the client.
  const signins = $derived(await getSignins());
  let sessions = $state<AccountSession[] | null>(untrack(() => signins?.sessions ?? null));
  let usage = $state<AccountUsage | null>(untrack(() => signins?.usage ?? null));
  let passkeys = $state<AccountPasskey[] | null>(untrack(() => signins?.passkeys ?? null));
  let grants = $state<AccountGrant[] | null>(untrack(() => signins?.grants ?? null));
  const account = new Loaded<true>();
  let loadedFor = $state<string | null>(null);

  $effect(() => {
    if (app.activeProfile?.kind === "managed") {
      void goto(client.href("/"));
    }
    const userId = app.user?.id ?? null;
    if (userId && loadedFor !== userId) {
      loadedFor = userId;
      void loadAccountData();
    }
  });

  async function loadAccountData() {
    await account.load(async (signal) => {
      const read = await Promise.all([
        getSessions(client),
        getUsage(client),
        getPasskeys(client),
        getGrants(client),
      ]);
      if (!signal.aborted) {
        [sessions, usage, passkeys, grants] = read;
      }
      return true;
    });
    if (failureOf(account.state)) {
      feedback.fail();
    }
  }

  // Refresh storage usage when the library changes on this device or from another device,
  // debounced so bursts of updates (such as imports) trigger a single request.
  let usageShownFor: unknown = null;
  $effect(() => {
    const shown = app.library.version;
    if (usageShownFor === null || usageShownFor === shown) {
      // Skip the initial library snapshot because its usage was already loaded with the page.
      usageShownFor = shown;
      return;
    }
    usageShownFor = shown;
    const timer = setTimeout(() => {
      getUsage(client).then(
        (value) => {
          usage = value;
        },
        () => {
          // Ignore transient failures; the next library change will retry.
        },
      );
    }, 1000);
    return () => {
      clearTimeout(timer);
    };
  });
</script>

<svelte:head><title>{$t`Settings`} · Streamist</title></svelte:head>

<div {...style("page-container page-container-narrow")}>
  <PageIntro
    title={$t`Settings`}
    description={$t`Your account, this device, and offline storage.`}
  />
  <FeedbackBanner />
  <AccountSection />
  <DeviceSection />
  <LibrarySection bind:usage {dates} />
  <OfflineSection />
  {#if app.canManageLibrary}
    <SettingsSection
      id="tags"
      title={$t`Tags`}
      description={$t`Group albums and tracks by your own labels. Tracks inherit the tags of their album.`}
    >
      <TagManager />
    </SettingsSection>
    <PolicySection />
  {/if}
  <PasskeysSection bind:passkeys {dates} loading={account} />
  <SettingsSection
    id="agents"
    title={$t`AI agents`}
    description={$t`Connect an AI agent of your choice to search and organize your library. You choose what it may do when it connects.`}
  >
    <ConnectAgent />
  </SettingsSection>
  <ConnectedAppsSection bind:grants {dates} loading={account} />
  <SigninsSection bind:sessions {dates} loading={account} />
  <AboutSection serverVersion={app.serverVersion} />
  <SignOutActions />
</div>
