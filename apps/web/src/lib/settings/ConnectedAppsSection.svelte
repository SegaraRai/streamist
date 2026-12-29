<script lang="ts">
  import { CONNECTED_APP_IDLE_DAYS } from "@streamist/core/account";
  import { GRANT_NAME_MAX_LENGTH } from "@streamist/core/text";
  import { Trans, msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { formatMoment, type DateDisplay } from "#lib/dates.ts";
  import { useKept } from "#lib/loading/answers.svelte.ts";
  import ListLoading from "#lib/loading/ListLoading.svelte";
  import { shown } from "#lib/loading/load.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { usePageFeedback } from "#lib/ui/feedback.svelte.ts";
  import { platform } from "#platform/client";

  import { grantsOf } from "./account-answers.ts";
  import BrowserHint from "./BrowserHint.svelte";
  import GrantPermissions from "./GrantPermissions.svelte";
  import GrantPermissionsDialog from "./GrantPermissionsDialog.svelte";
  import RenameForm from "./RenameForm.svelte";
  import { renameGrant, revokeGrant, updateGrantScopes, type AccountGrant } from "./settings.ts";
  import SettingsSection from "./SettingsSection.svelte";

  let {
    dates,
  }: {
    dates: DateDisplay;
  } = $props();

  const feedback = usePageFeedback();

  const app = useApp();
  const client = app.client;

  const answer = grantsOf(app);
  const kept = useKept(() => answer);
  const grants = $derived(shown(kept.state));

  let renamingId = $state<string | null>(null);
  let revokeGrantDialog = $state<HTMLDialogElement>();
  let selectedGrant = $state<AccountGrant>();
  let permissionsDialog = $state<GrantPermissionsDialog>();
</script>

<SettingsSection
  id="connected-apps"
  title={$t`Connected apps`}
  description={$t`Apps and agents that can use your account. One that goes unused for ${CONNECTED_APP_IDLE_DAYS} days is disconnected automatically.`}
>
  <div {...style("item-list")}>
    <ListLoading of={kept} />
    {#if grants}
      {#each grants as grant (grant.id)}
        <div {...style("item-row")}>
          <span {...style("item-row-icon")}>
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
              maxlength={GRANT_NAME_MAX_LENGTH}
              placeholder={grant.client.name}
              required={false}
              onsave={(name) =>
                feedback.run(
                  async () => {
                    await renameGrant(client, grant.id, name || null);
                    await answer.load();
                    renamingId = null;
                  },
                  msg`App renamed`,
                )
              }
              oncancel={() => {
                renamingId = null;
              }}
            />
          {:else}
            <div {...style("item-row-body")}>
              <div {...style("item-row-content")}>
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
                    <span {...style("chip")}>
                      {$t`This app`}
                    </span>
                  {/if}
                </span>
                <div {...style("mt-1.5")}>
                  <GrantPermissions
                    id={`grant-permissions-${grant.id}`}
                    scopes={grant.scopes}
                    onedit={grant.optionalScopes && (() => permissionsDialog?.open(grant))}
                  />
                </div>
              </div>
              {#if !grant.current}
                <div {...style("item-row-aside")}>
                  {$t`Last active ${formatMoment(grant.lastUsedAt, dates)}`}
                </div>
              {/if}
            </div>
            <div {...style("item-row-actions")}>
              <button
                {...style("button-icon")}
                type="button"
                aria-label={$t`Rename ${grant.name ?? grant.client.name}`}
                onclick={() => {
                  renamingId = grant.id;
                }}
              >
                <span {...style("icon-lucide--pencil")}></span>
              </button>
              {#if !grant.current}
                <button
                  {...style("button-icon-danger")}
                  type="button"
                  aria-label={$t`Disconnect ${grant.name ?? grant.client.name}`}
                  onclick={() => {
                    selectedGrant = grant;
                    revokeGrantDialog?.showModal();
                  }}
                >
                  <span {...style("icon-lucide--unplug")}></span>
                </button>
              {:else}
                <span {...style("button-icon-shape")} aria-hidden="true"></span>
              {/if}
            </div>
          {/if}
        </div>
      {:else}
        <p {...style("item-list-empty")}>
          {$t`No connected apps.`}
        </p>
      {/each}
    {/if}
  </div>
  {#if platform === "native"}
    <BrowserHint
      section="connected-apps"
      text={$t`You can change what connected agents and the CLI can do in your browser.`}
    />
  {/if}
</SettingsSection>

<GrantPermissionsDialog
  bind:this={permissionsDialog}
  {grants}
  onsave={async (grant, chosen) => {
    feedback.clear();
    const scopes = await updateGrantScopes(client, grant.id, chosen);
    answer.change((grants) =>
      grants.map((item) => (item.id === grant.id ? { ...item, scopes } : item)),
    );
    feedback.succeed(msg`Permissions changed`);
  }}
/>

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
    // The current app's own grant has no Disconnect button; signing out revokes it.
    await feedback.run(
      async () => {
        await revokeGrant(client, grant.id);
        answer.change((grants) => grants.filter(({ id }) => id !== grant.id));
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
