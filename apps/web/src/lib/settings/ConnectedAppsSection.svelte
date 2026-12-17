<script lang="ts">
  import { msg, t, Trans } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";

  import { formatMoment, type DateDisplay } from "./dates.ts";
  import { useSettingsFeedback } from "./feedback.svelte.ts";
  import GrantPermissions from "./GrantPermissions.svelte";
  import ListPlaceholder from "./ListPlaceholder.svelte";
  import RenameForm from "./RenameForm.svelte";
  import { getGrants, renameGrant, revokeGrant, type AccountGrant } from "./settings.ts";
  import SettingsSection from "./SettingsSection.svelte";

  let {
    grants = $bindable(),
    dates,
    failed,
  }: {
    grants: AccountGrant[] | null;
    dates: DateDisplay;
    /** Whether the list failed to load. */
    failed: boolean;
  } = $props();

  const app = useApp();
  const client = app.client;
  const feedback = useSettingsFeedback();

  let renamingId = $state<string | null>(null);
  let revokeGrantDialog = $state<HTMLDialogElement>();
  let selectedGrant = $state<AccountGrant>();
</script>

<SettingsSection
  id="connected-apps"
  title={$t`Connected apps`}
  description={$t`Apps and agents that can use your account. One that goes unused for 30 days is disconnected automatically.`}
>
  <div {...style("settings-list")}>
    {#if grants}
      {#each grants as grant (grant.id)}
        <div {...style("settings-row")}>
          <span {...style("settings-icon")}>
            <span
              {...style(
                {
                  CLI: "icon-lucide--terminal",
                  MCP: "icon-lucide--server",
                  Windows: "icon-lucide--laptop",
                  Android: "icon-lucide--smartphone",
                }[grant.client.platform],
              )}
            ></span>
          </span>
          {#if renamingId === grant.id}
            <RenameForm
              value={grant.name ?? ""}
              label={$t`App name`}
              maxlength={80}
              placeholder={grant.client.name}
              required={false}
              onsave={(name) =>
                feedback.run(
                  async () => {
                    await renameGrant(client, grant.id, name || null);
                    grants = await getGrants(client);
                    renamingId = null;
                  },
                  msg`App renamed`,
                )}
              oncancel={() => {
                renamingId = null;
              }}
            />
          {:else}
            <div {...style("settings-row-content")}>
              <span {...style("flex flex-wrap items-baseline gap-x-2 gap-y-1")}>
                <strong>
                  {grant.name ?? grant.client.name}
                </strong>
                {#if grant.name}
                  <span {...style("text-sm text-muted")}>
                    {grant.client.name}
                  </span>
                {/if}
                {#if grant.client.host}
                  <span {...style("text-sm text-muted")}>
                    {grant.client.host}
                  </span>
                {/if}
                {#if grant.current}
                  <span {...style("badge")}>
                    {$t`This app`}
                  </span>
                {/if}
              </span>
              <div {...style("mt-1.5")}>
                <GrantPermissions id={`grant-permissions-${grant.id}`} scopes={grant.scopes} />
              </div>
            </div>
            {#if !grant.current}
              <div {...style("settings-row-aside")}>
                {$t`Last active ${formatMoment(grant.lastUsedAt, dates)}`}
              </div>
            {/if}
            <div {...style("settings-row-actions")}>
              <button
                {...style("button-secondary")}
                type="button"
                onclick={() => {
                  renamingId = grant.id;
                }}
              >
                {$t`Rename`}
              </button>
              {#if !grant.current}
                <button
                  {...style("button-danger button-fit")}
                  type="button"
                  onclick={() => {
                    selectedGrant = grant;
                    revokeGrantDialog?.showModal();
                  }}
                >
                  {$t`Disconnect`}
                </button>
              {/if}
            </div>
          {/if}
        </div>
      {:else}
        <p {...style("settings-empty")}>
          {$t`No connected apps.`}
        </p>
      {/each}
    {:else}
      <ListPlaceholder {failed} />
    {/if}
  </div>
</SettingsSection>

<ConfirmDialog
  bind:element={revokeGrantDialog}
  labelledby="revoke-grant-title"
  title={$t`Disconnect this app?`}
  confirmLabel={$t`Disconnect`}
  danger
  onconfirm={async () => {
    const grant = selectedGrant;
    if (!grant) {
      return;
    }
    // This app's own grant has no Disconnect button: Sign out ends it.
    await feedback.run(
      async () => {
        await revokeGrant(client, grant.id);
        grants = grants?.filter(({ id }) => id !== grant.id) ?? null;
      },
      msg`App disconnected`,
    );
  }}
>
  {#snippet message()}
    {#if selectedGrant}
      <Trans>
        “<strong>{selectedGrant.name ?? selectedGrant.client.name}</strong>” can no longer use your
        account. You can connect it again later.
      </Trans>
    {/if}
  {/snippet}
</ConfirmDialog>
