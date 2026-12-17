<script lang="ts">
  import { msg, t, Trans } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { addPasskey } from "#lib/auth.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { platform } from "#platform/client";

  import { formatDay, type DateDisplay } from "./dates.ts";
  import { useSettingsFeedback } from "./feedback.svelte.ts";
  import ListPlaceholder from "./ListPlaceholder.svelte";
  import RenameForm from "./RenameForm.svelte";
  import { deletePasskey, getPasskeys, renamePasskey, type AccountPasskey } from "./settings.ts";
  import SettingsSection from "./SettingsSection.svelte";

  let {
    passkeys = $bindable(),
    dates,
    failed,
  }: {
    passkeys: AccountPasskey[] | null;
    dates: DateDisplay;
    /** Whether the list failed to load. */
    failed: boolean;
  } = $props();

  const app = useApp();
  const client = app.client;
  const feedback = useSettingsFeedback();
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
    {#if nativeClient}
      <p {...style("max-w-xs text-sm text-muted")}>
        {$t`Add, rename, and delete passkeys from the Streamist website in your system browser.`}
      </p>
    {:else}
      <button
        {...style("flex-none button-secondary max-sm:self-start")}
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
  <div {...style("settings-list")}>
    {#if passkeys}
      {#each passkeys as passkey}
        {@const device =
          passkey.deviceType === "multiDevice"
            ? $t`Multi-device passkey`
            : passkey.deviceType === "singleDevice"
              ? $t`Single-device passkey`
              : $t`Passkey`}
        <div {...style("settings-row")}>
          <span {...style("settings-icon")}>
            <span {...style("icon-lucide--key-round")}></span>
          </span>
          {#if renamingId === passkey.id}
            <RenameForm
              value={passkey.name}
              label={$t`Passkey name`}
              maxlength={512}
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
            <div {...style("settings-row-content")}>
              <strong>
                {passkey.name}
              </strong>
              <p {...style("settings-row-description")}>
                {device}
              </p>
            </div>
            <div {...style("settings-row-aside")}>
              {$t`Added ${formatDay(passkey.createdAt, dates)}`}
            </div>
            {#if !nativeClient}
              <div {...style("settings-row-actions")}>
                <button
                  {...style("button-secondary")}
                  type="button"
                  onclick={() => {
                    renamingId = passkey.id;
                  }}
                >
                  {$t`Rename`}
                </button>
                <button
                  {...style("button-danger button-fit")}
                  type="button"
                  onclick={() => {
                    selectedPasskey = passkey;
                    deleteDialog?.showModal();
                  }}
                >
                  {$t`Delete`}
                </button>
              </div>
            {/if}
          {/if}
        </div>
      {/each}
    {:else}
      <ListPlaceholder {failed} />
    {/if}
  </div>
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
