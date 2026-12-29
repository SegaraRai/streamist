<script lang="ts">
  import type { ArtistCreditView } from "@streamist/client";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { collectionLink } from "#lib/library/collection-ref.ts";
  import { creditRoleNames } from "#lib/library/credit-role-names.ts";
  import { groupCreditsByRole } from "#lib/library/credits.ts";
  import { useCurrentCollection } from "#lib/library/current-collection.ts";
  import { useApp } from "#lib/state.svelte.ts";

  let {
    credits,
    compact = false,
    onnavigate,
  }: {
    credits: readonly ArtistCreditView[];
    /** Inline layout for compact summaries such as under an album hero. */
    compact?: boolean;
    /** Called when an artist link is followed, e.g. to close an enclosing dialog. */
    onnavigate?: () => void;
  } = $props();

  const app = useApp();
  const client = app.client;
  const isCurrent = useCurrentCollection();

  const groups = $derived(groupCreditsByRole(credits));
</script>

{#snippet artist({ artistId, artistName, creditedAs }: ArtistCreditView)}
  {#if isCurrent({ kind: "artist", id: artistId })}
    <span {...style("text-muted")}>{creditedAs ?? artistName}</span>
  {:else}
    <a
      {...style("link-muted")}
      {...collectionLink(client, { kind: "artist", id: artistId })}
      onclick={onnavigate}
    >
      {creditedAs ?? artistName}
    </a>
  {/if}
{/snippet}

{#if groups.length}
  {#if compact}
    <dl {...style("flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-muted")}>
      {#each groups as group (group.role)}
        <div {...style("flex flex-wrap items-baseline gap-x-1.5")}>
          <dt {...style("text-muted font-medium")}>{$t(creditRoleNames[group.role])}:</dt>
          <dd {...style("select-text")}>
            {#each group.credits as credit, index (`${credit.artistId}-${index}`)}
              {#if index > 0}
                <span>{credit.leadingJoin ?? ", "}</span>
              {/if}{@render artist(credit)}{#if credit.roleLabel}
                <span {...style("text-xs text-muted")}>{" "}({credit.roleLabel})</span>
              {/if}
            {/each}
          </dd>
        </div>
      {/each}
    </dl>
  {:else}
    {#each groups as group (group.role)}
      <div {...style("definition-row")}>
        <dt {...style("definition-term")}>
          {$t(creditRoleNames[group.role])}
        </dt>
        <dd {...style("select-text definition-value")}>
          {#each group.credits as credit, index (`${credit.artistId}-${index}`)}
            {#if index > 0}
              <span>{credit.leadingJoin ?? ", "}</span>
            {/if}{@render artist(credit)}{#if credit.roleLabel}
              <span {...style("text-sm text-muted")}>{" "}({credit.roleLabel})</span>
            {/if}
          {/each}
        </dd>
      </div>
    {/each}
  {/if}
{/if}
