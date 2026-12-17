<script lang="ts">
  import { goto } from "$app/navigation";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import AboutSection from "#lib/about/AboutSection.svelte";
  import ConnectAgent from "#lib/agents/ConnectAgent.svelte";
  import { fixturesEnabled } from "#lib/api.ts";
  import { dateDisplay } from "#lib/dates.ts";
  import { getAppData } from "#lib/library/app-data.remote.ts";
  import AccountSection from "#lib/settings/AccountSection.svelte";
  import ConnectedAppsSection from "#lib/settings/ConnectedAppsSection.svelte";
  import DeviceSection from "#lib/settings/DeviceSection.svelte";
  import LibrarySection from "#lib/settings/LibrarySection.svelte";
  import OfflineSection from "#lib/settings/OfflineSection.svelte";
  import PasskeysSection from "#lib/settings/PasskeysSection.svelte";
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

  const data = $derived(await getAppData());
  const dates = $derived(dateDisplay(app.user?.locale, data.timeZone));

  // The account's lists, rendered with the page and read again once it runs.
  const signins = $derived(await getSignins());
  let sessions = $state<AccountSession[] | null>(untrack(() => signins?.sessions ?? null));
  let usage = $state<AccountUsage | null>(untrack(() => signins?.usage ?? null));
  let passkeys = $state<AccountPasskey[] | null>(untrack(() => signins?.passkeys ?? null));
  let grants = $state<AccountGrant[] | null>(untrack(() => signins?.grants ?? null));
  let accountDataFailed = $state(false);
  let loadedFor = $state<string | null>(null);

  $effect(() => {
    if (app.activeProfile?.kind === "managed") {
      void goto(client.href("/"));
    }
    // A fixture build has no signed-in user; its lists come from the preview scenario.
    const account = app.user?.id ?? (fixturesEnabled ? "fixture" : null);
    if (account && loadedFor !== account) {
      loadedFor = account;
      void loadAccountData();
    }
  });

  async function loadAccountData() {
    accountDataFailed = false;
    try {
      [sessions, usage, passkeys, grants] = await Promise.all([
        getSessions(client),
        getUsage(client),
        getPasskeys(client),
        getGrants(client),
      ]);
    } catch {
      accountDataFailed = true;
      feedback.fail();
    }
  }

  // What the library stores changes with it, here or on another device: read it again then.
  // Changes in a burst, such as an import, are read once they settle.
  let usageShownFor: unknown = null;
  $effect(() => {
    const shown = app.library.snapshot;
    if (app.library.status !== "ready") {
      return;
    }
    if (usageShownFor === null || usageShownFor === shown) {
      // The library the page opened with: its usage came with the page.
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
          // The next change reads it again.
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
  <AccountSection session={data.session} />
  <DeviceSection />
  <LibrarySection {usage} />
  <OfflineSection />
  {#if app.canManageLibrary}
    <SettingsSection
      id="tags"
      title={$t`Tags`}
      description={$t`Group albums and tracks by your own labels. Tracks inherit the tags of their album.`}
    >
      <TagManager />
    </SettingsSection>
  {/if}
  <PasskeysSection bind:passkeys {dates} failed={accountDataFailed} />
  <SettingsSection
    id="agents"
    title={$t`AI agents`}
    description={$t`Connect an AI agent of your choice to search and organize your library. You choose what it may do when it connects.`}
  >
    <ConnectAgent />
  </SettingsSection>
  <ConnectedAppsSection bind:grants {dates} failed={accountDataFailed} />
  <SigninsSection bind:sessions {dates} failed={accountDataFailed} />
  <AboutSection serverVersion={data.session?.serverVersion} />
  <SignOutActions />
</div>
