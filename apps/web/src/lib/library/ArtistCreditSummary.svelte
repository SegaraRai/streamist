<script lang="ts">
  import type { Collection } from "@streamist/client";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { creditWordings, vocalPartners, type VocalPartner } from "#lib/library/artist-credits.ts";
  import { collectionPath } from "#lib/library/collection-ref.ts";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const client = app.client;

  let { artist }: { artist: Collection } = $props();

  const partners = $derived(vocalPartners(app.library.contents, artist.id));
  const wordings = $derived(
    creditWordings(app.library.contents, artist.id).flatMap(({ creditedAs }) =>
      creditedAs && creditedAs !== artist.title ? [creditedAs] : [],
    ),
  );
</script>

{#snippet people(term: string, list: readonly VocalPartner[])}
  <div {...style("flex flex-wrap items-baseline gap-x-1.5")}>
    <dt {...style("font-medium")}>{term}:</dt>
    <dd {...style("select-text")}>
      {#each list as { id, name, roleLabels }, index (id)}
        {#if index > 0}<span>{", "}</span>{/if}<a
          {...style("text-ink underline-offset-[0.2em] actionable:afvh:underline")}
          href={client.href(collectionPath({ kind: "artist", id }))}
        >
          {name}
        </a>{#if roleLabels.length}<span {...style("text-xs")}>
            {" "}({roleLabels.join(", ")})
          </span>{/if}
      {/each}
    </dd>
  </div>
{/snippet}

{#if partners.vocalists.length || partners.singsFor.length || wordings.length}
  <dl {...style("grid mb-6 gap-1.5 text-sm text-muted")}>
    {#if partners.vocalists.length}
      {@render people($t`Vocalists`, partners.vocalists)}
    {/if}
    {#if partners.singsFor.length}
      {@render people($t`Vocalist for`, partners.singsFor)}
    {/if}
    {#if wordings.length}
      <div {...style("flex flex-wrap items-baseline gap-x-1.5")}>
        <dt {...style("font-medium")}>{$t`Credited as`}:</dt>
        <dd {...style("min-w-0 wrap-break-word select-text")}>
          {wordings.join(", ")}
        </dd>
      </div>
    {/if}
  </dl>
{/if}
