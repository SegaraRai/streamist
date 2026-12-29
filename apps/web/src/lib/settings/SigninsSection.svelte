<script lang="ts">
  import { Trans, msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { formatMoment, type DateDisplay } from "#lib/dates.ts";
  import { useKept } from "#lib/loading/answers.svelte.ts";
  import ListLoading from "#lib/loading/ListLoading.svelte";
  import { shown } from "#lib/loading/load.ts";
  import { defaultPlaybackDeviceName } from "#lib/playback/device.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { usePageFeedback } from "#lib/ui/feedback.svelte.ts";

  import { sessionsOf } from "./account-answers.ts";
  import { revokeSession, type AccountSession } from "./settings.ts";
  import SettingsSection from "./SettingsSection.svelte";

  let {
    dates,
  }: {
    dates: DateDisplay;
  } = $props();

  const feedback = usePageFeedback();

  const app = useApp();
  const client = app.client;

  const answer = sessionsOf(app);
  const kept = useKept(() => answer);
  const sessions = $derived(shown(kept.state));

  let signOutBrowserDialog = $state<HTMLDialogElement>();
  let selectedSession = $state<AccountSession>();

  function browserName({ userAgent }: AccountSession): string {
    return userAgent ? defaultPlaybackDeviceName("web", userAgent) : $t`Unknown browser`;
  }
</script>

<SettingsSection
  id="signed-in-devices"
  title={$t`Signed-in browsers`}
  description={$t`Browsers signed in to your account.`}
>
  <div {...style("item-list")}>
    <ListLoading of={kept} />
    {#if sessions}
      {#each sessions as session (session.id)}
        <div {...style("item-row")}>
          <span {...style("item-row-icon")}>
            <span
              {...style(
                /Android|iPhone|iPad/u.test(session.userAgent ?? "")
                  ? "icon-lucide--smartphone"
                  : "icon-lucide--monitor",
              )}
            ></span>
          </span>
          <div {...style("item-row-body")}>
            <div {...style("item-row-content")}>
              <span {...style("flex flex-wrap items-center gap-2")}>
                <strong title={session.userAgent}>
                  {browserName(session)}
                </strong>
                {#if session.current}
                  <span {...style("chip")}>
                    {$t`This device`}
                  </span>
                {/if}
              </span>
            </div>
            <div {...style("item-row-aside")}>
              {$t`Last active ${formatMoment(session.lastSeenAt, dates)}`}
            </div>
          </div>
          {#if !session.current}
            <button
              {...style("button-icon-danger")}
              type="button"
              aria-label={$t`Sign out ${browserName(session)}`}
              onclick={() => {
                selectedSession = session;
                signOutBrowserDialog?.showModal();
              }}
            >
              <span {...style("icon-lucide--log-out")}></span>
            </button>
          {:else}
            <!-- Spacer aligning the current browser row with rows that have a sign-out button. -->
            <span {...style("button-icon-shape")} aria-hidden="true"></span>
          {/if}
        </div>
      {:else}
        <p {...style("item-list-empty")}>
          {$t`No browsers are signed in.`}
        </p>
      {/each}
    {/if}
  </div>
</SettingsSection>

<ConfirmDialog
  bind:element={signOutBrowserDialog}
  labelledby="sign-out-browser-title"
  title={$t`Sign out this browser?`}
  confirmLabel={$t`Sign out`}
  danger
  onconfirm={async () => {
    const session = selectedSession;
    if (!session) {
      return;
    }
    await feedback.run(
      async () => {
        await revokeSession(client, session.id);
        answer.change((sessions) => sessions.filter(({ id }) => id !== session.id));
      },
      msg`Browser signed out`,
    );
  }}
>
  {#snippet message()}
    {#if selectedSession}
      <Trans>
        You will need to sign in again on “<strong>{browserName(selectedSession)}</strong>” with a
        passkey.
      </Trans>
    {/if}
  {/snippet}
</ConfirmDialog>
