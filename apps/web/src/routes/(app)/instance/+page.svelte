<script lang="ts">
  import type { MessageDescriptor } from "@lingui/core";
  import { INVITATION_EXPIRY_DAYS } from "@streamist/core/account";
  import { BACKUP_RETENTION_DAYS } from "@streamist/core/maintenance";
  import { USERNAME_MAX_LENGTH } from "@streamist/core/text";
  import { Trans, msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import { dateDisplay, formatDay, formatMoment } from "#lib/dates.ts";
  import { LocalizedError } from "#lib/i18n.ts";
  import {
    backupsNeedAttention,
    createInvitation,
    getBackups,
    getInvitations,
    getMembers,
    revokeInvitation,
    type BackupStatus,
    type CreatedInvitation,
    type Invitation,
    type Member,
  } from "#lib/instance/instance.ts";
  import { getInstanceOverview } from "#lib/instance/overview.remote.ts";
  import SettingsSection from "#lib/settings/SettingsSection.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import Avatar from "#lib/ui/Avatar.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";

  const app = useApp();
  const client = app.client;

  // Initial render uses the instance overview loaded on the server.
  const overview = $derived(await getInstanceOverview());
  let members = $state<Member[] | null>(untrack(() => overview?.members ?? null));
  let invitations = $state<Invitation[] | null>(untrack(() => overview?.invitations ?? null));
  let loadError = $state<MessageDescriptor | null>(null);
  let username = $state("");
  let creating = $state(false);
  let createError = $state<MessageDescriptor | null>(null);
  let created = $state<CreatedInvitation | null>(null);
  let copied = $state(false);
  let revokeDialog = $state<HTMLDialogElement>();
  let selected = $state<Invitation>();
  let loadedFor = $state<string | null>(untrack(() => (overview ? (app.user?.id ?? null) : null)));

  const dates = $derived(dateDisplay(app.user?.locale, app.timeZone));
  const date = (value: string) => formatMoment(value, dates);
  const day = (value: string) => formatDay(value, dates);
  const describe = (error: unknown) =>
    error instanceof LocalizedError ? error.descriptor : msg`The operation failed`;

  async function load() {
    loadError = null;
    try {
      [members, invitations] = await Promise.all([getMembers(client), getInvitations(client)]);
    } catch (error) {
      loadError = describe(error);
    }
  }

  $effect(() => {
    if (app.user && app.instanceOwner && loadedFor !== app.user.id) {
      loadedFor = app.user.id;
      void load();
    }
  });

  let backups = $state<BackupStatus | null>(untrack(() => overview?.backups ?? null));
  let backupsFor = $state<string | null>(untrack(() => (backups ? (app.user?.id ?? null) : null)));
  let backupsError = $state(false);

  $effect(() => {
    if (app.user && app.instanceOwner && backupsFor !== app.user.id) {
      backupsFor = app.user.id;
      getBackups(client).then(
        (status) => {
          backups = status;
        },
        () => {
          backupsError = true;
        },
      );
    }
  });

  const backupOutcomes = {
    running: msg`Running`,
    succeeded: msg`Succeeded`,
    partial: msg`Some libraries were not backed up`,
    failed: msg`Failed`,
    interrupted: msg`Stopped before it finished`,
  } as const;

  async function create() {
    if (creating) {
      return;
    }
    creating = true;
    createError = null;
    try {
      // Invitation links are shown only once, so a failed creation preserves the currently displayed link.
      created = await createInvitation(client, username.trim() || null);
      copied = false;
      username = "";
      invitations = await getInvitations(client);
    } catch (error) {
      createError = describe(error);
    } finally {
      creating = false;
    }
  }

  async function copy(url: string) {
    await navigator.clipboard.writeText(url);
    copied = true;
  }
</script>

<svelte:head><title>{$t`Instance`} · Streamist</title></svelte:head>

<div {...style("page-container page-container-narrow")}>
  <PageIntro
    title={$t`Instance`}
    description={$t`See who uses this Streamist, invite someone new, and check its backups.`}
  />

  {#if !app.instanceOwner}
    <p {...style("text-muted select-text")}>
      {$t`Only the owner of this Streamist can use this page.`}
    </p>
  {:else}
    {#if loadError}
      <p {...style("mb-4 text-danger select-text")} role="alert">
        {$t(loadError)}
      </p>
    {/if}

    <SettingsSection id="members" title={$t`Members`}>
      <div {...style("select-text item-list")}>
        {#if !members && !loadError}
          <p {...style("item-list-empty")}>
            {$t`Loading…`}
          </p>
        {/if}
        {#each members ?? [] as member (member.id)}
          <div {...style("item-row")}>
            <Avatar {...style("size-10 flex-none")} id={member.id} />
            <div {...style("item-row-body")}>
              <div {...style("item-row-content")}>
                <span {...style("flex flex-wrap items-center gap-2")}>
                  <strong>
                    {member.displayName}
                  </strong>
                  {#if member.owner}
                    <span {...style("chip")}>
                      {$t`Owner`}
                    </span>
                  {/if}
                </span>
                <p {...style("item-row-description")}>
                  @{member.username}
                </p>
              </div>
              <div {...style("item-row-aside")}>
                {#if member.lastActiveAt}
                  <span>
                    {$t`Last active ${date(member.lastActiveAt)}`}
                  </span>
                {/if}
                <span>
                  {$t`Joined ${day(member.createdAt)}`}
                </span>
              </div>
            </div>
          </div>
        {/each}
      </div>
    </SettingsSection>

    <SettingsSection
      id="backups"
      title={$t`Backups`}
      description={$t`Every day the accounts and every library are copied to the backup bucket, which keeps each copy for ${BACKUP_RETENTION_DAYS} days.`}
    >
      {#if backupsError}
        <p {...style("px-1 pb-5 text-sm text-danger select-text")} role="alert">
          {$t`Could not load backup status.`}
        </p>
      {:else if backups}
        {const latest = $derived(backups.latest)}
        {#if backupsNeedAttention(backups, overview?.readAt ?? Date.now())}
          <p
            {...style(
              "mb-4 p-4 text-sm text-danger bg-raised rounded-ui-sm border border-line select-text",
            )}
            role="alert"
          >
            {#if backups.lastSucceededAt}
              {$t`The library has not been backed up completely since ${date(backups.lastSucceededAt)}.`}
            {:else}
              {$t`No backup has finished completely yet.`}
            {/if}
          </p>
        {/if}
        <div {...style("select-text item-list")}>
          {#if latest}
            <div {...style("item-row")}>
              <span {...style("item-row-icon")}>
                <span
                  {...style(
                    latest.outcome === "succeeded"
                      ? "icon-lucide--circle-check text-success"
                      : latest.outcome === "running"
                        ? "icon-lucide--loader-circle animate-spin"
                        : "icon-lucide--circle-alert text-danger",
                  )}
                ></span>
              </span>
              <div {...style("item-row-body")}>
                <div {...style("item-row-content")}>
                  <strong>
                    {$t(backupOutcomes[latest.outcome])}
                  </strong>
                  {#if latest.error}
                    <p {...style("break-all item-row-description")}>
                      {latest.error}
                    </p>
                  {/if}
                  {#each latest.failures as failure (failure)}
                    <p {...style("break-all item-row-description")}>
                      {failure}
                    </p>
                  {/each}
                </div>
                <div {...style("item-row-aside")}>
                  {#if !backups.lastSucceededAt || latest.outcome !== "succeeded"}
                    <span>
                      {$t`Started ${date(latest.startedAt)}`}
                    </span>
                  {/if}
                  {#if backups.lastSucceededAt}
                    <span>
                      {$t`Last complete ${date(backups.lastSucceededAt)}`}
                    </span>
                  {/if}
                </div>
              </div>
            </div>
          {:else}
            <p {...style("item-list-empty")}>
              {$t`No backup has run yet.`}
            </p>
          {/if}
        </div>
        <p {...style("mt-3 px-1 text-sm text-muted tabular-nums select-text")}>
          {$t`Next backup runs ${date(backups.nextRunAt)}.`}
        </p>
      {:else}
        <p {...style("px-1 pb-5 text-sm text-muted")}>
          {$t`Loading…`}
        </p>
      {/if}
    </SettingsSection>

    <SettingsSection
      id="invitations"
      title={$t`Invitations`}
      description={$t`Each link lets one person join within ${INVITATION_EXPIRY_DAYS} days.`}
    >
      <form
        {...style("grid px-1 pb-5 items-end gap-3 split:grid-cols-[1fr_auto]")}
        onsubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <label {...style("form-field")}>
          {$t`Username`}
          <input
            {...style("form-control")}
            autocomplete="off"
            maxlength={USERNAME_MAX_LENGTH}
            placeholder={$t`Leave empty to let them choose`}
            bind:value={username}
          />
        </label>
        <button {...style("button-secondary")} type="submit" disabled={creating}>
          <span {...style("icon-lucide--user-plus flex-none")}></span>
          {$t`Create link`}
        </button>
        {#if createError}
          <p {...style("text-sm text-danger select-text split:col-span-2")} role="alert">
            {$t(createError)}
          </p>
        {/if}
      </form>

      {#if created}
        <div
          {...style("grid mb-5 p-4 gap-3 bg-raised rounded-ui-sm border border-line select-text")}
        >
          <p {...style("text-sm")}>
            {#if created.invitation.username}
              <Trans>
                Send this link to the person you are inviting. They can join as
                <strong>@{created.invitation.username}</strong> until {date(
                  created.invitation.expiresAt,
                )}.
              </Trans>
            {:else}
              {$t`Send this link to the person you are inviting. They can join until ${date(created.invitation.expiresAt)} and choose a username themselves.`}
            {/if}
            {#if created.replaced}
              {$t`The earlier link for this username no longer works.`}
            {/if}
          </p>
          <div {...style("flex items-center gap-2")}>
            <output {...style("min-w-0 flex-1 font-mono text-sm break-all select-all")}>
              {created.url}
            </output>
            <button
              {...style("flex-none button-secondary")}
              type="button"
              onclick={() => {
                void copy(created!.url);
              }}
            >
              <span
                {...style(copied ? "icon-lucide--check flex-none" : "icon-lucide--copy flex-none")}
              ></span>
              {copied ? $t`Copied` : $t`Copy`}
            </button>
          </div>
          <p {...style("text-xs text-muted")}>
            {$t`Copy it now. The link is not shown again.`}
          </p>
        </div>
      {/if}

      <div {...style("select-text item-list")}>
        {#each invitations ?? [] as invitation (invitation.id)}
          <div {...style("item-row")}>
            <span {...style("item-row-icon")}>
              <span {...style("icon-lucide--link")}></span>
            </span>
            <div {...style("item-row-body")}>
              <div {...style("item-row-content")}>
                {#if invitation.username}
                  <strong>@{invitation.username}</strong>
                {:else}
                  <span {...style("text-muted")}>
                    {$t`Any username`}
                  </span>
                {/if}
              </div>
              <div {...style("item-row-aside")}>
                <span>{$t`Expires ${date(invitation.expiresAt)}`}</span>
                <span>{$t`Created ${day(invitation.createdAt)}`}</span>
              </div>
            </div>
            <button
              {...style("button-danger button-fit")}
              type="button"
              onclick={() => {
                selected = invitation;
                revokeDialog?.showModal();
              }}
            >
              {$t`Revoke`}
            </button>
          </div>
        {:else}
          {#if invitations}
            <p {...style("select-text item-list-empty")}>
              {$t`No open invitations.`}
            </p>
          {/if}
        {/each}
      </div>
    </SettingsSection>
  {/if}
</div>

<ConfirmDialog
  bind:element={revokeDialog}
  labelledby="revoke-invitation-title"
  title={$t`Revoke this invitation?`}
  confirmLabel={$t`Revoke`}
  danger
  onconfirm={async () => {
    const invitation = selected;
    if (!invitation) {
      return;
    }
    try {
      await revokeInvitation(client, invitation.id);
      invitations = invitations?.filter(({ id }) => id !== invitation.id) ?? null;
      if (created?.invitation.id === invitation.id) {
        created = null;
      }
    } catch (error) {
      loadError = describe(error);
    }
  }}
>
  {#snippet message()}
    {$t`The link stops working, and no one can join with it.`}
  {/snippet}
</ConfirmDialog>
