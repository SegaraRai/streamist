<script lang="ts">
  import { goto } from "$app/navigation";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import AboutSection from "#lib/about/AboutSection.svelte";
  import ConnectAgent from "#lib/agents/ConnectAgent.svelte";
  import { dateDisplay } from "#lib/dates.ts";
  import { withPage } from "#lib/loading/page-data.ts";
  import { grantsOf, passkeysOf, sessionsOf, usageOf } from "#lib/settings/account-answers.ts";
  import AccountSection from "#lib/settings/AccountSection.svelte";
  import ConnectedAppsSection from "#lib/settings/ConnectedAppsSection.svelte";
  import DeviceSection from "#lib/settings/DeviceSection.svelte";
  import LibrarySection from "#lib/settings/LibrarySection.svelte";
  import OfflineSection from "#lib/settings/OfflineSection.svelte";
  import PasskeysSection from "#lib/settings/PasskeysSection.svelte";
  import PolicySection from "#lib/settings/PolicySection.svelte";
  import SettingsSection from "#lib/settings/SettingsSection.svelte";
  import { getSignins } from "#lib/settings/signins.remote.ts";
  import SigninsSection from "#lib/settings/SigninsSection.svelte";
  import SignOutActions from "#lib/settings/SignOutActions.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import TagManager from "#lib/tags/TagManager.svelte";
  import { PageFeedback, setPageFeedback } from "#lib/ui/feedback.svelte.ts";
  import FeedbackBanner from "#lib/ui/FeedbackBanner.svelte";

  setPageFeedback(new PageFeedback());

  const app = useApp();
  const client = app.client;

  const dates = $derived(dateDisplay(app.user?.locale, app.timeZone));

  const signins = $derived(await withPage(getSignins));

  untrack(() => {
    if (signins) {
      sessionsOf(app).set(signins.sessions);
      grantsOf(app).set(signins.grants);
      passkeysOf(app).set(signins.passkeys);
      if (signins.usage) {
        usageOf(app).set(signins.usage);
      }
    }
  });

  $effect(() => {
    if (app.activeProfile?.kind === "managed") {
      void goto(client.href("/"));
    }
  });
</script>

<svelte:head>
  <title>{$t`Settings`} · Streamist</title>
</svelte:head>

<div {...style("page-container page-container-narrow")}>
  <PageIntro
    title={$t`Settings`}
    description={$t`Your account, this device, and offline storage.`}
  />
  <FeedbackBanner />
  <AccountSection />
  <DeviceSection />
  <LibrarySection {dates} />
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
  <PasskeysSection {dates} />
  <SettingsSection
    id="agents"
    title={$t`AI agents`}
    description={$t`Connect an AI agent of your choice to search and organize your library. You choose what it may do when it connects.`}
  >
    <ConnectAgent />
  </SettingsSection>
  <ConnectedAppsSection {dates} />
  <SigninsSection {dates} />
  <AboutSection serverVersion={app.serverVersion} />
  <SignOutActions />
</div>
