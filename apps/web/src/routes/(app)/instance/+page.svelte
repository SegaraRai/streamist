<script lang="ts">
  import type { MessageDescriptor } from "@lingui/core";
  import { msg, t, Trans } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import { LocalizedError } from "#lib/i18n.ts";
  import {
    createInvitation,
    getInvitations,
    getMembers,
    revokeInvitation,
    type CreatedInvitation,
    type Invitation,
    type Member,
  } from "#lib/instance/instance.ts";
  import { getMembersOverview } from "#lib/instance/members.remote.ts";
  import { getAppData } from "#lib/library/app-data.remote.ts";
  import { dateDisplay, formatDay, formatMoment } from "#lib/settings/dates.ts";
  import SettingsSection from "#lib/settings/SettingsSection.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import Avatar from "#lib/ui/Avatar.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";

  const app = useApp();
  const client = app.client;

  // The first render lists what the server read with the page.
  const overview = $derived(await getMembersOverview());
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

  const data = $derived(await getAppData());
  const dates = $derived(dateDisplay(app.user?.locale, data.timeZone));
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

  async function create() {
    if (creating) {
      return;
    }
    creating = true;
    createError = null;
    try {
      // A link is shown only once: a failure keeps the one on screen.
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
    description={$t`See who uses this Streamist and invite someone new.`}
  />

  {#if !app.instanceOwner}
    <p {...style("text-muted")}>
      {$t`Only the owner of this Streamist can use this page.`}
    </p>
  {:else}
    {#if loadError}
      <p {...style("mb-4 text-danger")} role="alert">
        {$t(loadError)}
      </p>
    {/if}

    <SettingsSection id="members" title={$t`Members`}>
      <div {...style("settings-list")}>
        {#if !members && !loadError}
          <p {...style("settings-empty")}>
            {$t`Loading…`}
          </p>
        {/if}
        {#each members ?? [] as member (member.id)}
          <div {...style("settings-row")}>
            <Avatar {...style("size-10 flex-none")} id={member.id} />
            <div {...style("settings-row-content")}>
              <span {...style("flex flex-wrap items-center gap-2")}>
                <strong>
                  {member.displayName}
                </strong>
                {#if member.owner}
                  <span {...style("badge")}>
                    {$t`Owner`}
                  </span>
                {/if}
              </span>
              <p {...style("settings-row-description")}>
                @{member.username}
              </p>
            </div>
            <div {...style("settings-row-aside max-sm:pl-13.5")}>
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
        {/each}
      </div>
    </SettingsSection>

    <SettingsSection
      id="invitations"
      title={$t`Invitations`}
      description={$t`Each link lets one person join within 7 days.`}
    >
      <form
        {...style("grid px-1 pb-5 items-end gap-3 sm:grid-cols-[1fr_auto]")}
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
            maxlength="64"
            placeholder={$t`Leave empty to let them choose`}
            bind:value={username}
          />
        </label>
        <button {...style("button-secondary")} type="submit" disabled={creating}>
          <span {...style("icon-lucide--user-plus flex-none")}></span>
          {$t`Create link`}
        </button>
        {#if createError}
          <p {...style("text-sm text-danger sm:col-span-2")} role="alert">
            {$t(createError)}
          </p>
        {/if}
      </form>

      {#if created}
        <div {...style("grid mb-5 p-4 gap-3 bg-raised rounded-ui-sm border border-line")}>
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

      <div {...style("settings-list")}>
        {#each invitations ?? [] as invitation (invitation.id)}
          <div {...style("settings-row")}>
            <span {...style("settings-icon")}>
              <span {...style("icon-lucide--link")}></span>
            </span>
            <div {...style("settings-row-content")}>
              {#if invitation.username}
                <strong>@{invitation.username}</strong>
              {:else}
                <span {...style("text-muted")}>
                  {$t`Any username`}
                </span>
              {/if}
            </div>
            <div {...style("settings-row-aside")}>
              <span>{$t`Expires ${date(invitation.expiresAt)}`}</span>
              <span>{$t`Created ${day(invitation.createdAt)}`}</span>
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
            <p {...style("settings-empty")}>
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
