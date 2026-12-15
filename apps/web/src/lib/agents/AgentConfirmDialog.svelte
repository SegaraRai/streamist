<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";
  import DestructiveConfirmDialog from "#lib/ui/DestructiveConfirmDialog.svelte";

  import type { AgentConfirmation, AgentConfirmations } from "./agent-confirmations.svelte.ts";

  let { confirmations }: { confirmations: AgentConfirmations } = $props();

  const app = useApp();

  let element = $state<HTMLDialogElement>();
  let shown = $state<AgentConfirmation | null>(null);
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

  function tagName(id: string): string {
    return app.library.tags.find((tag) => tag.id === id)?.name ?? id;
  }
</script>

<DestructiveConfirmDialog
  bind:element
  labelledby="agent-confirm-title"
  title={shown?.name === "merge_artists"
    ? $t`Let the agent merge artists?`
    : $t`Let the agent delete a tag?`}
  confirmLabel={shown?.name === "merge_artists" ? $t`Merge` : $t`Delete`}
  onconfirm={() => {
    shown?.settle(true);
  }}
>
  {#snippet children()}
    <p {...style("text-muted leading-relaxed")}>
      {$t`An agent using this page asks to do this. Nothing changes unless you allow it.`}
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
    {/if}
  {/snippet}
</DestructiveConfirmDialog>
