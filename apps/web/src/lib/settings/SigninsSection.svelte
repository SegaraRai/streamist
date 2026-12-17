<script lang="ts">
  import { msg, t, Trans } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { defaultPlaybackDeviceName } from "#lib/playback/device.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";

  import { formatMoment, type DateDisplay } from "./dates.ts";
  import { useSettingsFeedback } from "./feedback.svelte.ts";
  import ListPlaceholder from "./ListPlaceholder.svelte";
  import { revokeSession, type AccountSession } from "./settings.ts";
  import SettingsSection from "./SettingsSection.svelte";

  let {
    sessions = $bindable(),
    dates,
    failed,
  }: {
    sessions: AccountSession[] | null;
    dates: DateDisplay;
    /** Whether the list failed to load. */
    failed: boolean;
  } = $props();

  const app = useApp();
  const client = app.client;
  const feedback = useSettingsFeedback();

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
  <div {...style("settings-list")}>
    {#if sessions}
      {#each sessions as session}
        <div {...style("settings-row")}>
          <span {...style("settings-icon")}>
            <span
              {...style(
                /Android|iPhone|iPad/u.test(session.userAgent ?? "")
                  ? "icon-lucide--smartphone"
                  : "icon-lucide--monitor",
              )}
            ></span>
          </span>
          <div {...style("settings-row-content")}>
            <span {...style("flex flex-wrap items-center gap-2")}>
              <strong title={session.userAgent}>
                {browserName(session)}
              </strong>
              {#if session.current}
                <span {...style("badge")}>
                  {$t`This device`}
                </span>
              {/if}
            </span>
          </div>
          <div {...style("settings-row-aside")}>
            {$t`Last active ${formatMoment(session.lastSeenAt, dates)}`}
          </div>
          {#if !session.current}
            <button
              {...style("button-danger button-fit")}
              type="button"
              onclick={() => {
                selectedSession = session;
                signOutBrowserDialog?.showModal();
              }}
            >
              {$t`Sign out`}
            </button>
          {/if}
        </div>
      {:else}
        <p {...style("settings-empty")}>
          {$t`No browsers are signed in.`}
        </p>
      {/each}
    {:else}
      <ListPlaceholder {failed} />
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
        sessions = sessions?.filter(({ id }) => id !== session.id) ?? null;
      },
      msg`Browser signed out`,
    );
  }}
>
  {#snippet message()}
    {#if selectedSession}
      <Trans>
        “<strong>{browserName(selectedSession)}</strong>” has to sign in again with a passkey.
      </Trans>
    {/if}
  {/snippet}
</ConfirmDialog>
