<script lang="ts">
  import { TEXT_MAX_LENGTH } from "@streamist/core/text";
  import { Trans, msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { addPasskey } from "#lib/auth.ts";
  import { formatDay, type DateDisplay } from "#lib/dates.ts";
  import ListLoading from "#lib/loading/ListLoading.svelte";
  import type { Loadable } from "#lib/loading/load.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { usePageFeedback } from "#lib/ui/feedback.svelte.ts";
  import { platform } from "#platform/client";

  import BrowserHint from "./BrowserHint.svelte";
  import RenameForm from "./RenameForm.svelte";
  import { deletePasskey, getPasskeys, renamePasskey, type AccountPasskey } from "./settings.ts";
  import SettingsSection from "./SettingsSection.svelte";

  let {
    passkeys = $bindable(),
    dates,
    loading,
  }: {
    passkeys: AccountPasskey[] | null;
    dates: DateDisplay;
    /** The reading of the list, along with the rest of the page. */
    loading: Loadable;
  } = $props();

  const app = useApp();
  const client = app.client;
  const feedback = usePageFeedback();
  const nativeClient = platform === "native";

  let renamingId = $state<string | null>(null);
  let deleteDialog = $state<HTMLDialogElement>();
  let selectedPasskey = $state<AccountPasskey>();
</script>

<SettingsSection
  id="passkeys"
  title={$t`Passkeys`}
  description={$t`Sign in with these instead of a password.`}
>
  {#snippet actions()}
    {#if !nativeClient}
      <button
        {...style("flex-none button-secondary max-split:self-start")}
        type="button"
        onclick={() =>
          void feedback.run(
            async () => {
              await addPasskey(client);
              passkeys = await getPasskeys(client);
            },
            msg`Passkey added`,
          )}
      >
        <span {...style("icon-lucide--plus flex-none")}></span>
        {$t`Add passkey`}
      </button>
    {/if}
  {/snippet}
  <div {...style("item-list")}>
    {#if passkeys}
      {#each passkeys as passkey}
        {const device = $derived(
          passkey.deviceType === "multiDevice"
            ? $t`Multi-device passkey`
            : passkey.deviceType === "singleDevice"
              ? $t`Single-device passkey`
              : $t`Passkey`,
        )}
        <div {...style("item-row")}>
          <span {...style("item-row-icon")}>
            <span {...style("icon-lucide--key-round")}></span>
          </span>
          {#if renamingId === passkey.id}
            <RenameForm
              value={passkey.name}
              label={$t`Passkey name`}
              maxlength={TEXT_MAX_LENGTH}
              onsave={(name) =>
                feedback.run(
                  async () => {
                    await renamePasskey(client, passkey.id, name);
                    passkeys = await getPasskeys(client);
                    renamingId = null;
                  },
                  msg`Passkey renamed`,
                )}
              oncancel={() => {
                renamingId = null;
              }}
            />
          {:else}
            <div {...style("item-row-body")}>
              <div {...style("item-row-content")}>
                <strong>
                  {passkey.name}
                </strong>
                <p {...style("item-row-description")}>
                  {device}
                </p>
              </div>
              <div {...style("item-row-aside")}>
                {$t`Added ${formatDay(passkey.createdAt, dates)}`}
              </div>
            </div>
            {#if !nativeClient}
              <div {...style("item-row-actions")}>
                <button
                  {...style("button-icon")}
                  type="button"
                  aria-label={$t`Rename ${passkey.name}`}
                  onclick={() => {
                    renamingId = passkey.id;
                  }}
                >
                  <span {...style("icon-lucide--pencil")}></span>
                </button>
                <button
                  {...style("button-icon-danger")}
                  type="button"
                  aria-label={$t`Delete ${passkey.name}`}
                  onclick={() => {
                    selectedPasskey = passkey;
                    deleteDialog?.showModal();
                  }}
                >
                  <span {...style("icon-lucide--trash-2")}></span>
                </button>
              </div>
            {/if}
          {/if}
        </div>
      {/each}
    {:else}
      <ListLoading of={loading} />
    {/if}
  </div>
  {#if nativeClient}
    <BrowserHint
      section="passkeys"
      text={$t`You can add, rename, and delete passkeys in your browser.`}
    />
  {/if}
</SettingsSection>

<ConfirmDialog
  bind:element={deleteDialog}
  labelledby="delete-passkey-title"
  title={$t`Delete passkey?`}
  confirmLabel={$t`Delete`}
  danger
  onconfirm={async () => {
    const passkey = selectedPasskey;
    if (!passkey) {
      return;
    }
    await feedback.run(
      async () => {
        await deletePasskey(client, passkey.id);
        passkeys = await getPasskeys(client);
      },
      msg`Passkey deleted`,
    );
  }}
>
  {#snippet message()}
    {#if selectedPasskey}
      <Trans>
        Delete “<strong>{selectedPasskey.name}</strong>”?
      </Trans>
    {/if}
  {/snippet}
</ConfirmDialog>
