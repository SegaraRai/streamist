<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getInvitations } from "#lib/instance/instance.ts";
  import { defaultPlaybackDeviceName } from "#lib/playback/device.ts";
  import { getGrants, getSessions } from "#lib/settings/settings.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import DestructiveConfirmDialog from "#lib/ui/DestructiveConfirmDialog.svelte";

  import type { AgentConfirmation, AgentConfirmations } from "./agent-confirmations.svelte.ts";

  let { confirmations }: { confirmations: AgentConfirmations } = $props();

  const app = useApp();

  let element = $state<HTMLDialogElement>();
  let shown = $state.raw<AgentConfirmation | null>(null);
  const current = $derived(confirmations.pending[0] ?? null);

  // One call at a time: the dialog opens for the oldest and reopens for the next.
  $effect(() => {
    if (current && current !== shown && element && !element.open) {
      shown = current;
      element.showModal();
    }
  });

  // Closing the dialog any way but confirming declines the call; a settled call stays settled.
  $effect(() => {
    const dialog = element;
    if (!dialog) {
      return;
    }
    const closed = () => {
      shown?.settle(false);
      shown = null;
    };
    dialog.addEventListener("close", closed);
    return () => {
      dialog.removeEventListener("close", closed);
    };
  });

  function field(name: string): string {
    const input = shown?.input;
    const value =
      typeof input === "object" && input !== null && name in input
        ? (input as Record<string, unknown>)[name]
        : undefined;
    return typeof value === "string" ? value : "";
  }

  function artistName(id: string): string {
    return (
      app.library.collections.find((entry) => entry.kind === "artist" && entry.id === id)?.title ??
      id
    );
  }

  // A sign-in is named by what Settings shows for it, read when the dialog opens.
  let signinName = $state<string | null>(null);
  let invitationName = $state<string | null>(null);
  $effect(() => {
    const call = shown;
    signinName = null;
    invitationName = null;
    if (call?.name === "disconnect_app") {
      const id = field("appId");
      void getGrants(app.client)
        .then((grants) => {
          const grant = grants.find((entry) => entry.id === id);
          if (shown === call && grant) {
            signinName = grant.name ?? grant.client.name;
          }
        })
        .catch(() => {});
    } else if (call?.name === "sign_out_browser") {
      const id = field("sessionId");
      void getSessions(app.client)
        .then((sessions) => {
          const session = sessions.find((entry) => entry.id === id);
          if (shown === call && session) {
            signinName = session.current
              ? $t`This device`
              : session.userAgent
                ? defaultPlaybackDeviceName("web", session.userAgent)
                : $t`Unknown browser`;
          }
        })
        .catch(() => {});
    } else if (call?.name === "revoke_invitation") {
      const id = field("invitationId");
      void getInvitations(app.client)
        .then((invitations) => {
          const invitation = invitations.find((entry) => entry.id === id);
          if (shown === call && invitation) {
            invitationName = invitation.username
              ? `@${invitation.username}`
              : $t`They choose a username`;
          }
        })
        .catch(() => {});
    }
  });

  const titles = $derived({
    merge_artists: $t`Let the agent merge artists?`,
    delete_tag: $t`Let the agent delete a tag?`,
    disconnect_app: $t`Let the agent disconnect an app?`,
    sign_out_browser: $t`Let the agent sign out a browser?`,
    create_invitation: $t`Let the agent create an invitation?`,
    revoke_invitation: $t`Let the agent revoke an invitation?`,
  } as Record<string, string>);

  const confirmLabels = $derived({
    merge_artists: $t`Merge`,
    delete_tag: $t`Delete`,
    disconnect_app: $t`Disconnect`,
    sign_out_browser: $t`Sign out`,
    create_invitation: $t`Create link`,
    revoke_invitation: $t`Revoke`,
  } as Record<string, string>);

  function tagName(id: string): string {
    return app.library.tags.find((tag) => tag.id === id)?.name ?? id;
  }
</script>

<DestructiveConfirmDialog
  bind:element
  labelledby="agent-confirm-title"
  title={titles[shown?.name ?? ""] ?? ""}
  confirmLabel={confirmLabels[shown?.name ?? ""] ?? ""}
  onconfirm={() => {
    shown?.settle(true);
  }}
>
  {#snippet children()}
    <p {...style("text-muted leading-relaxed")}>
      {$t`An agent on this page wants to do the following.`}
    </p>
    {#if shown?.name === "merge_artists"}
      <section {...style("action-details-card")}>
        <span {...style("section-eyebrow")}>
          {$t`Deleted artist`}
        </span>
        <strong>
          {artistName(field("sourceArtistId"))}
        </strong>
      </section>
      <section {...style("action-details-card")}>
        <span {...style("section-eyebrow")}>
          {$t`Receives its credits, aliases and images`}
        </span>
        <strong>
          {artistName(field("targetArtistId"))}
        </strong>
      </section>
    {:else if shown?.name === "delete_tag"}
      <p {...style("text-muted leading-relaxed")}>
        {$t`The tag will be removed from every album and track. Profile rules for it stop applying.`}
      </p>
      <section {...style("action-details-card")}>
        <span {...style("section-eyebrow")}>
          {$t`Tag`}
        </span>
        <strong>
          {tagName(field("tagId"))}
        </strong>
      </section>
    {:else if shown?.name === "disconnect_app"}
      <p {...style("text-muted leading-relaxed")}>
        {$t`The app can no longer use your account. You can connect it again later.`}
      </p>
      <section {...style("action-details-card")}>
        <span {...style("section-eyebrow")}>
          {$t`Connected app`}
        </span>
        <strong>
          {signinName ?? field("appId")}
        </strong>
      </section>
    {:else if shown?.name === "sign_out_browser"}
      <p {...style("text-muted leading-relaxed")}>
        {$t`This browser has to sign in again with a passkey.`}
      </p>
      <section {...style("action-details-card")}>
        <span {...style("section-eyebrow")}>
          {$t`Browser`}
        </span>
        <strong>
          {signinName ?? field("sessionId")}
        </strong>
      </section>
    {:else if shown?.name === "create_invitation"}
      <p {...style("text-muted leading-relaxed")}>
        {$t`One person with the link can join this Streamist within 7 days.`}
      </p>
      <section {...style("action-details-card")}>
        <span {...style("section-eyebrow")}>
          {$t`Username`}
        </span>
        <strong>
          {field("username") || $t`They choose a username`}
        </strong>
      </section>
    {:else if shown?.name === "revoke_invitation"}
      <p {...style("text-muted leading-relaxed")}>
        {$t`The link stops working, and no one can join with it.`}
      </p>
      <section {...style("action-details-card")}>
        <span {...style("section-eyebrow")}>
          {$t`Invitation`}
        </span>
        <strong>
          {invitationName ?? field("invitationId")}
        </strong>
      </section>
    {/if}
  {/snippet}
</DestructiveConfirmDialog>
