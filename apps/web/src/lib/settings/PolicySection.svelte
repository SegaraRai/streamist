<script lang="ts">
  import { LIMITS } from "@streamist/core/limits";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { ApiRequestError } from "#lib/api.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { usePageFeedback } from "#lib/ui/feedback.svelte.ts";
  import { platform } from "#platform/client";

  import BrowserHint from "./BrowserHint.svelte";
  import { getPolicy, savePolicy, type LibraryPolicy } from "./settings.ts";
  import SettingsSection from "./SettingsSection.svelte";

  const app = useApp();
  const client = app.client;
  const feedback = usePageFeedback();
  // Only browser sessions can edit the policy; token-authenticated native apps show it read-only.
  const nativeClient = platform === "native";

  let saved = $state<LibraryPolicy | null>(null);
  let text = $state("");
  let saving = $state(false);
  let loadedFor: string | null = null;

  $effect(() => {
    const account = app.user?.id ?? null;
    if (!account || loadedFor === account) {
      return;
    }
    loadedFor = account;
    getPolicy(client).then(
      (policy) => {
        saved = policy;
        text = policy.text;
      },
      () => {
        feedback.fail(msg`Could not load the library policy`);
      },
    );
  });

  async function save() {
    if (!saved) {
      return;
    }
    feedback.clear();
    saving = true;
    try {
      saved = await savePolicy(client, { text, baseVersion: saved.version });
      text = saved.text;
      feedback.succeed(msg`Library policy saved`);
    } catch (cause) {
      feedback.fail(
        cause instanceof ApiRequestError && cause.status === 409
          ? msg`The policy was updated elsewhere. Copy your changes, then reload the page.`
          : msg`Could not save the library policy`,
      );
    } finally {
      saving = false;
    }
  }
</script>

<SettingsSection
  id="policy"
  title={$t`Library policy`}
  description={$t`How you want your library organized. Connected agents read this before editing.`}
>
  <form
    {...style("grid px-1 py-5 gap-4 settings-card")}
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <textarea
      {...style("form-control")}
      aria-label={$t`Library policy`}
      rows="6"
      maxlength={LIMITS.policyText}
      readonly={nativeClient}
      disabled={!saved || saving}
      placeholder={$t`For example: Keep "feat." as each release prints it. Leave the genre empty.`}
      bind:value={text}></textarea>
    {#if !nativeClient}
      <button
        {...style("justify-self-end button-secondary button-fit")}
        type="submit"
        disabled={!app.online || !saved || saving || text === saved.text}
      >
        {$t`Save policy`}
      </button>
    {/if}
  </form>
  {#if nativeClient}
    <BrowserHint section="policy" text={$t`You can edit the policy in your browser.`} />
  {/if}
</SettingsSection>
