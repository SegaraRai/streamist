<script lang="ts">
  import type { ArtistCreditView } from "@streamist/client";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { collectionPath } from "#lib/library/collection-ref.ts";
  import { creditRoleNames } from "#lib/library/credit-role-names.ts";
  import { groupCreditsByRole } from "#lib/library/credits.ts";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const client = app.client;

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

  const groups = $derived(groupCreditsByRole(credits));
</script>

{#if groups.length}
  {#if compact}
    <dl {...style("flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-muted")}>
      {#each groups as group (group.role)}
        <div {...style("flex flex-wrap items-baseline gap-x-1.5")}>
          <dt {...style("text-muted font-medium")}>
            {$t(creditRoleNames[group.role])}:
          </dt>
          <dd {...style("select-text")}>
            {#each group.credits as credit, index (`${credit.artistId}-${index}`)}
              {#if index > 0}
                <span>{credit.leadingJoin ?? ", "}</span>
              {/if}
              <a
                {...style("link-muted")}
                href={client.href(collectionPath({ kind: "artist", id: credit.artistId }))}
                onclick={onnavigate}
              >
                {credit.creditedAs ?? credit.artistName}
              </a>
              {#if credit.roleLabel}
                <span {...style("text-xs text-muted")}>
                  {" "}({credit.roleLabel})
                </span>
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
            {#if index > 0}<span>{credit.leadingJoin ?? ", "}</span>{/if}<a
              {...style("link-muted")}
              href={client.href(collectionPath({ kind: "artist", id: credit.artistId }))}
              onclick={onnavigate}
            >
              {credit.creditedAs ?? credit.artistName}
            </a>{#if credit.roleLabel}<span {...style("text-sm text-muted")}>
                {" "}({credit.roleLabel})
              </span>{/if}
          {/each}
        </dd>
      </div>
    {/each}
  {/if}
{/if}
