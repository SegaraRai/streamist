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
  import { backupsOf, invitationsOf, membersOf } from "#lib/instance/instance-answers.ts";
  import {
    backupsNeedAttention,
    createInvitation,
    revokeInvitation,
    startBackup,
    type CreatedInvitation,
    type Invitation,
  } from "#lib/instance/instance.ts";
  import { getInstanceOverview } from "#lib/instance/overview.remote.ts";
  import { useKept } from "#lib/loading/answers.svelte.ts";
  import ListLoading from "#lib/loading/ListLoading.svelte";
  import { shown } from "#lib/loading/load.ts";
  import { withPage } from "#lib/loading/page-data.ts";
  import SettingsSection from "#lib/settings/SettingsSection.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import Avatar from "#lib/ui/Avatar.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";

  const app = useApp();
  const client = app.client;

  const answers = {
    members: membersOf(app),
    invitations: invitationsOf(app),
    backups: backupsOf(app),
  };
  const overview = $derived(await withPage(getInstanceOverview));

  untrack(() => {
    if (overview) {
      answers.members.set(overview.members);
      answers.invitations.set(overview.invitations);
      if (overview.backups) {
        answers.backups.set(overview.backups);
      }
    }
  });

  const memberList = useKept(() => (app.instanceOwner ? answers.members : null));
  const members = $derived(shown(memberList.state));
  const invitationList = useKept(() => (app.instanceOwner ? answers.invitations : null));
  const invitations = $derived(shown(invitationList.state));
  const backupStatus = useKept(() => (app.instanceOwner ? answers.backups : null));
  const backups = $derived(shown(backupStatus.state));
  const backupBlock = $derived(backups?.blockedBy ?? null);

  let username = $state("");
  let creating = $state(false);
  let createError = $state<MessageDescriptor | null>(null);
  let created = $state<CreatedInvitation | null>(null);
  let copied = $state(false);
  let revokeDialog = $state<HTMLDialogElement>();
  let startingBackup = $state(false);
  let backupError = $state<MessageDescriptor | null>(null);
  let selected = $state<Invitation>();
  let revokeError = $state<MessageDescriptor | null>(null);

  const dates = $derived(dateDisplay(app.user?.locale, app.timeZone));
  const date = (value: string) => formatMoment(value, dates);
  const day = (value: string) => formatDay(value, dates);
  const describe = (error: unknown) =>
    error instanceof LocalizedError ? error.descriptor : msg`The operation failed`;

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
      await answers.invitations.load();
    } catch (error) {
      createError = describe(error);
    } finally {
      creating = false;
    }
  }

  async function backUp() {
    if (startingBackup) {
      return;
    }
    startingBackup = true;
    backupError = null;
    try {
      answers.backups.set(await startBackup(client));
    } catch (error) {
      backupError = describe(error);
      await answers.backups.load();
    } finally {
      startingBackup = false;
    }
  }

  // Follows a running backup to its end, and unlocks the button once the daily one is over.
  $effect(() => {
    if (!backupBlock) {
      return;
    }
    const timer = setInterval(
      () => {
        void answers.backups.load();
      },
      backupBlock === "running" ? 3_000 : 30_000,
    );
    return () => {
      clearInterval(timer);
    };
  });

  async function copy(url: string) {
    await navigator.clipboard.writeText(url);
    copied = true;
  }
</script>

<svelte:head>
  <title>{$t`Instance`} · Streamist</title>
</svelte:head>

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
    <SettingsSection id="members" title={$t`Members`}>
      <div {...style("select-text item-list")}>
        <ListLoading of={memberList} />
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
                <p {...style("item-row-description")}>@{member.username}</p>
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
      {#snippet actions()}
        <button
          {...style("button-secondary")}
          type="button"
          disabled={!backups || backupBlock !== null || startingBackup}
          onclick={() => {
            void backUp();
          }}
        >
          <span {...style("icon-lucide--database-backup flex-none")}></span>
          {$t`Back up now`}
        </button>
      {/snippet}
      {#if backupError}
        <p {...style("mb-4 px-1 text-sm text-danger select-text")} role="alert">
          {$t(backupError)}
        </p>
      {/if}
      {#if backupStatus.state.status === "failed"}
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
          {#if backupBlock === "scheduled"}
            {$t`The daily backup is about to run, so you cannot start another one now.`}
          {:else}
            {$t`Next backup runs ${date(backups.nextRunAt)}.`}
          {/if}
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
                <strong>@{created.invitation.username}</strong> until
                {date(created.invitation.expiresAt)}.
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

      {#if revokeError}
        <p {...style("mb-4 px-1 text-sm text-danger select-text")} role="alert">
          {$t(revokeError)}
        </p>
      {/if}
      <div {...style("select-text item-list")}>
        <ListLoading of={invitationList} />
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
    revokeError = null;
    try {
      await revokeInvitation(client, invitation.id);
      answers.invitations.change((open) => open.filter(({ id }) => id !== invitation.id));
      if (created?.invitation.id === invitation.id) {
        created = null;
      }
    } catch (error) {
      revokeError = describe(error);
    }
  }}
>
  {#snippet message()}
    {$t`The link stops working, and no one can join with it.`}
  {/snippet}
</ConfirmDialog>
