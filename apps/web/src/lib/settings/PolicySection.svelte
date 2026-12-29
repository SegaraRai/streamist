<script lang="ts">
  import { LIMITS } from "@streamist/core/limits";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import { ApiRequestError } from "#lib/api.ts";
  import { LocalizedError } from "#lib/i18n.ts";
  import { useKept } from "#lib/loading/answers.svelte.ts";
  import { shown } from "#lib/loading/load.ts";
  import { Task } from "#lib/loading/task.svelte.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { usePageFeedback } from "#lib/ui/feedback.svelte.ts";
  import { platform } from "#platform/client";

  import { policyOf } from "./account-answers.ts";
  import BrowserHint from "./BrowserHint.svelte";
  import { savePolicy, type LibraryPolicy } from "./settings.ts";
  import SettingsSection from "./SettingsSection.svelte";

  const feedback = usePageFeedback();

  const app = useApp();
  const client = app.client;
  // Only browser sessions can edit the policy; token-authenticated native apps show it read-only.
  const nativeClient = platform === "native";

  const answer = policyOf(app);
  const policy = useKept(() => answer);

  /** What `text` started from. A policy that is read later does not take the place of edits. */
  let saved = $state.raw<LibraryPolicy | null>(null);
  let text = $state("");
  const saving = new Task();

  $effect.pre(() => {
    const read = shown(policy.state);
    untrack(() => {
      if (read && (!saved || text === saved.text)) {
        saved = read;
        text = read.text;
      }
    });
  });

  $effect(() => {
    if (policy.state.status === "failed") {
      feedback.fail(msg`Could not load the library policy`);
    }
  });

  /** Saves the policy over the one that was read, unless that was changed elsewhere since. */
  async function replace(baseVersion: LibraryPolicy["version"]) {
    let updated;
    try {
      updated = await savePolicy(client, { text, baseVersion });
    } catch (cause) {
      throw new LocalizedError(
        cause instanceof ApiRequestError && cause.status === 409
          ? msg`The policy was updated elsewhere. Copy your changes, then reload the page.`
          : msg`Could not save the library policy`,
      );
    }
    saved = updated;
    text = updated.text;
    answer.set(updated);
  }

  async function save() {
    if (saved) {
      const { version } = saved;
      await saving.run(() => feedback.run(() => replace(version), msg`Library policy saved`));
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
      disabled={!saved || saving.running}
      placeholder={$t`For example: Keep "feat." as each release prints it. Leave the genre empty.`}
      bind:value={text}
    ></textarea>
    {#if !nativeClient}
      <button
        {...style("justify-self-end button-secondary button-fit")}
        type="submit"
        disabled={!app.online || !saved || saving.running || text === saved.text}
      >
        {$t`Save policy`}
      </button>
    {/if}
  </form>
  {#if nativeClient}
    <BrowserHint section="policy" text={$t`You can edit the policy in your browser.`} />
  {/if}
</SettingsSection>
