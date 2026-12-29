<script lang="ts">
  import { goto } from "$app/navigation";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { logout } from "#lib/api.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { usePageFeedback } from "#lib/ui/feedback.svelte.ts";
  import { leaveAccount, platform, switchAccount } from "#platform/client";

  const feedback = usePageFeedback();

  const app = useApp();
  const client = app.client;
  const nativeClient = platform === "native";

  let signOutDialog = $state<HTMLDialogElement>();

  async function signOut() {
    feedback.clear();
    try {
      if (app.user) {
        app.offline.stop();
        await app.player.finishHistory();
        await logout(client, app.user.id);
      }
    } catch {
      feedback.fail();
      return;
    }
    app.clearSession();
    if (nativeClient) {
      await leaveAccount();
      return;
    }
    await goto("/login");
  }
</script>

<div {...style("flex flex-wrap items-center gap-3")}>
  {#if nativeClient}
    <button
      {...style("button-secondary button-fit")}
      type="button"
      onclick={() => {
        void switchAccount();
      }}
    >
      <span {...style("icon-lucide--users text-lg")}></span>
      {$t`Switch or add account`}
    </button>
  {/if}
  <button
    {...style("button-danger button-fit")}
    type="button"
    onclick={() => {
      signOutDialog?.showModal();
    }}
  >
    <span {...style("icon-lucide--log-out text-lg")}></span>
    {$t`Sign out`}
  </button>
</div>

<ConfirmDialog
  bind:element={signOutDialog}
  labelledby="sign-out-title"
  title={$t`Sign out of Streamist?`}
  message={$t`Music saved offline and changes that have not been sent yet are removed from this device. Your library stays on the server.`}
  confirmLabel={$t`Sign out`}
  danger
  onconfirm={signOut}
/>
