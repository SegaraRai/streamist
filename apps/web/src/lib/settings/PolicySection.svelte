<script lang="ts">
  import { LIMITS } from "@streamist/core/limits";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useKept } from "#lib/loading/answers.svelte.ts";
  import { shown } from "#lib/loading/load.ts";
  import { Task } from "#lib/loading/task.svelte.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ChangedElsewhere from "#lib/ui/ChangedElsewhere.svelte";
  import { usePageFeedback } from "#lib/ui/feedback.svelte.ts";
  import { SyncedDraft } from "#lib/ui/synced-draft.svelte.ts";
  import { platform } from "#platform/client";

  import { policyOf } from "./account-answers.ts";
  import BrowserHint from "./BrowserHint.svelte";
  import { savePolicy } from "./settings.ts";
  import SettingsSection from "./SettingsSection.svelte";

  const feedback = usePageFeedback();

  const app = useApp();
  const client = app.client;
  // Only browser sessions can edit the policy; token-authenticated native apps show it read-only.
  const nativeClient = platform === "native";

  const answer = policyOf(app);
  const policy = useKept(() => answer);

  const saved = $derived(shown(policy.state));
  const text = new SyncedDraft(
    () => saved?.text ?? "",
    () => saved?.version ?? 0,
  );
  const saving = new Task();

  $effect(() => {
    if (policy.state.status === "failed") {
      feedback.fail(msg`Could not load the library policy`);
    }
  });

  async function save() {
    await saving.run(() =>
      feedback.run(
        () =>
          text.save(
            async (value, baseVersion) => {
              answer.set(
                await savePolicy(client, {
                  text: value,
                  baseVersion,
                }),
              );
            },
            () => answer.load(),
          ),
        msg`Library policy saved`,
      ),
    );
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
    <ChangedElsewhere draft={text} />
    <textarea
      {...style("form-control")}
      aria-label={$t`Library policy`}
      rows="6"
      maxlength={LIMITS.policyText}
      readonly={nativeClient}
      disabled={!saved || saving.running}
      placeholder={$t`For example: Keep "feat." as each release prints it. Leave the genre empty.`}
      bind:value={text.value}
    ></textarea>
    {#if !nativeClient}
      <button
        {...style("justify-self-end button-secondary button-fit")}
        type="submit"
        disabled={!app.online || !saved || saving.running || !text.changed}
      >
        {$t`Save policy`}
      </button>
    {/if}
  </form>
  {#if nativeClient}
    <BrowserHint section="policy" text={$t`You can edit the policy in your browser.`} />
  {/if}
</SettingsSection>
