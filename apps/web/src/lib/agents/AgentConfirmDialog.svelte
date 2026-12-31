<script lang="ts">
  import { INVITATION_EXPIRY_DAYS } from "@streamist/core/account";
  import { AlbumMergeRequestSchema, ArtistSplitRequestSchema } from "@streamist/core/management";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getInvitations } from "#lib/instance/instance.ts";
  import { defaultPlaybackDeviceName } from "#lib/playback/device.ts";
  import { getGrants, getSessions } from "#lib/settings/settings.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import DestructiveConfirmDialog from "#lib/ui/DestructiveConfirmDialog.svelte";

  import type { AgentConfirmation, AgentConfirmations } from "./agent-confirmations.svelte.ts";

  /** Maximum number of entities to resolve names for in a confirmation dialog. */
  const NAMED = 200;

  let {
    confirmations,
  }: {
    confirmations: AgentConfirmations;
  } = $props();

  const app = useApp();

  let element = $state<HTMLDialogElement>();
  let shown = $state.raw<AgentConfirmation | null>(null);
  const current = $derived(confirmations.pending[0] ?? null);

  // Process one confirmation at a time: open for the oldest pending call, then reopen for the next.
  $effect(() => {
    if (current && current !== shown && element && !element.open) {
      shown = current;
      element.showModal();
    }
  });

  // Dismissing the dialog without confirming declines the call; already-settled calls are ignored.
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

  const nameOf = (id: string) => app.library.titleOf(id) ?? id;

  // Resolve entity names referenced by the tool call that are not cached locally.
  $effect(() => {
    const ids = JSON.stringify(shown?.input ?? null).match(
      /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gu,
    );
    void app.library.fetchTitles([...new Set(ids)].slice(0, NAMED)).catch(() => {});
  });

  /** Display names of the replacement artists in a split operation. */
  const splitNames = $derived.by(() => {
    const parts = ArtistSplitRequestSchema.safeParse(shown?.input).data?.parts ?? [];
    return parts.map(({ artistId, createName }) => createName ?? nameOf(artistId));
  });

  /** New disc numbers in an album merge. */
  const mergedDiscs = $derived(
    AlbumMergeRequestSchema.safeParse(shown?.input).data?.discNumbers ?? [],
  );

  /** Details of the item to be deleted, using its display name from the library. */
  const deletions = $derived.by(() => {
    const call = shown;
    switch (call?.name) {
      case "delete_album":
        return {
          eyebrow: $t`Album`,
          name: nameOf(field("albumId")),
          note: $t`Its tracks, images and files are deleted too.`,
        };
      case "delete_artist":
        return {
          eyebrow: $t`Artist`,
          name: nameOf(field("artistId")),
          note: null,
        };
      case "delete_track":
        return {
          eyebrow: $t`Track`,
          name: nameOf(field("trackId")),
          note: $t`Its files are deleted and it is removed from all playlists.`,
        };
      case "delete_playlist":
        return {
          eyebrow: $t`Playlist`,
          name: nameOf(field("playlistId")),
          note: $t`Its tracks stay in the library.`,
        };
      case "delete_image":
        return {
          eyebrow: $t`Image`,
          name: field("imageId"),
          note: null,
        };
      case "delete_attachment":
        return {
          eyebrow: $t`Attachment`,
          name: nameOf(field("attachmentId")),
          note: null,
        };
      case "delete_profile":
        return {
          eyebrow: $t`Profile`,
          name:
            app.profiles.find((profile) => profile.id === field("profileId"))?.name ??
            field("profileId"),
          note: $t`Its rules are deleted. The library is not changed.`,
        };
      default:
        return null;
    }
  });

  // Resolve display names for sessions, connected apps, and invitations when the dialog opens.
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
    split_artist: $t`Let the agent split an artist?`,
    delete_tag: $t`Let the agent delete a tag?`,
    merge_albums: $t`Let the agent merge albums?`,
    delete_album: $t`Let the agent delete an album?`,
    delete_artist: $t`Let the agent delete an artist?`,
    delete_track: $t`Let the agent delete a track?`,
    delete_playlist: $t`Let the agent delete a playlist?`,
    delete_image: $t`Let the agent delete an image?`,
    delete_attachment: $t`Let the agent delete an attachment?`,
    delete_profile: $t`Let the agent delete a profile?`,
    repair_library: $t`Let the agent repair the library?`,
    disconnect_app: $t`Let the agent disconnect an app?`,
    sign_out_browser: $t`Let the agent sign out a browser?`,
    create_invitation: $t`Let the agent create an invitation?`,
    revoke_invitation: $t`Let the agent revoke an invitation?`,
  } as Record<string, string>);

  const confirmLabels = $derived({
    merge_artists: $t`Merge`,
    split_artist: $t`Split`,
    delete_tag: $t`Delete`,
    merge_albums: $t`Merge`,
    delete_album: $t`Delete`,
    delete_artist: $t`Delete`,
    delete_track: $t`Delete`,
    delete_playlist: $t`Delete`,
    delete_image: $t`Delete`,
    delete_attachment: $t`Delete`,
    delete_profile: $t`Delete`,
    repair_library: $t`Repair`,
    disconnect_app: $t`Disconnect`,
    sign_out_browser: $t`Sign out`,
    create_invitation: $t`Create link`,
    revoke_invitation: $t`Revoke`,
  } as Record<string, string>);

  function tagName(id: string): string {
    return nameOf(id);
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
        <span {...style("detail-label")}>
          {$t`Deleted artist`}
        </span>
        <strong>
          {nameOf(field("sourceArtistId"))}
        </strong>
      </section>
      <section {...style("action-details-card")}>
        <span {...style("detail-label")}>
          {$t`Receives its credits, aliases and images`}
        </span>
        <strong>
          {nameOf(field("targetArtistId"))}
        </strong>
      </section>
    {:else if shown?.name === "split_artist"}
      <section {...style("action-details-card")}>
        <span {...style("detail-label")}>
          {$t`Artist to split`}
        </span>
        <strong>
          {nameOf(field("sourceArtistId"))}
        </strong>
      </section>
      <section {...style("action-details-card")}>
        <span {...style("detail-label")}>
          {$t`Artists credited instead`}
        </span>
        <strong>
          {splitNames.join(", ")}
        </strong>
      </section>
    {:else if deletions}
      {#if deletions.note}
        <p {...style("text-muted leading-relaxed")}>
          {deletions.note}
        </p>
      {/if}
      <section {...style("action-details-card")}>
        <span {...style("detail-label")}>
          {deletions.eyebrow}
        </span>
        <strong>
          {deletions.name}
        </strong>
      </section>
    {:else if shown?.name === "merge_albums"}
      <section {...style("action-details-card")}>
        <span {...style("detail-label")}>
          {$t`Deleted album`}
        </span>
        <strong>
          {nameOf(field("sourceAlbumId"))}
        </strong>
      </section>
      <section {...style("action-details-card")}>
        <span {...style("detail-label")}>
          {$t`Receives its tracks and images`}
        </span>
        <strong>
          {nameOf(field("targetAlbumId"))}
        </strong>
      </section>
      {#if mergedDiscs.length}
        <section {...style("action-details-card")}>
          <span {...style("detail-label")}>
            {$t`Disc numbers`}
          </span>
          {#each mergedDiscs as { from, to } (from)}
            <strong>{$t`Disc ${String(from)}`} → {$t`Disc ${String(to)}`}</strong>
          {/each}
        </section>
      {/if}
    {:else if shown?.name === "repair_library"}
      <p {...style("text-muted leading-relaxed")}>
        {$t`Broken references are removed, unused files are deleted, and stuck imports are restarted.`}
      </p>
    {:else if shown?.name === "delete_tag"}
      <p {...style("text-muted leading-relaxed")}>
        {$t`The tag will be removed from every album and track. Profile rules for it stop applying.`}
      </p>
      <section {...style("action-details-card")}>
        <span {...style("detail-label")}>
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
        <span {...style("detail-label")}>
          {$t`Connected app`}
        </span>
        <strong>
          {signinName ?? field("appId")}
        </strong>
      </section>
    {:else if shown?.name === "sign_out_browser"}
      <p {...style("text-muted leading-relaxed")}>
        {$t`You will need to sign in again on this browser with a passkey.`}
      </p>
      <section {...style("action-details-card")}>
        <span {...style("detail-label")}>
          {$t`Browser`}
        </span>
        <strong>
          {signinName ?? field("sessionId")}
        </strong>
      </section>
    {:else if shown?.name === "create_invitation"}
      <p {...style("text-muted leading-relaxed")}>
        {$t`One person with the link can join this Streamist within ${INVITATION_EXPIRY_DAYS} days.`}
      </p>
      <section {...style("action-details-card")}>
        <span {...style("detail-label")}>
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
        <span {...style("detail-label")}>
          {$t`Invitation`}
        </span>
        <strong>
          {invitationName ?? field("invitationId")}
        </strong>
      </section>
    {/if}
  {/snippet}
</DestructiveConfirmDialog>
