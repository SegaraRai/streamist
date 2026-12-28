<script lang="ts">
  import type { ArtistCreditView } from "@streamist/client";
  import { artistLineParts } from "@streamist/core/library";
  import { style, type StyleProps } from "stillwind/svelte";

  import { collectionLink } from "#lib/library/collection-ref.ts";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();

  let {
    text,
    credits,
    artistId,
    onnavigate,
    class: className,
    style: inline,
  }: StyleProps & {
    /** Fallback artist string rendered when structured performing credits are absent. */
    text: string;
    credits?: readonly ArtistCreditView[] | undefined;
    /** Fallback artist ID linked by `text` when structured performing credits are absent. */
    artistId?: string | undefined;
    onnavigate?: (event: MouseEvent) => void;
  } = $props();

  // Each performer links to their artist page; joiners ("feat.", "&") render as plain text.
  const artist = (id: string) => collectionLink(app.client, { kind: "artist", id });

  const parts = $derived(artistLineParts(credits ?? []));
  const link = $derived(style("link-muted", style.forward({ class: className, style: inline })));
</script>

<!-- Render inline so the parent container controls wrapping and truncation. -->
{#if parts.length}
  {#each parts as part, index (`${part.credit.artistId}-${String(index)}`)}
    {part.join}<a {...link} {...artist(part.credit.artistId)} onclick={onnavigate}>{part.name}</a>
  {/each}
{:else if artistId}
  <a {...link} {...artist(artistId)} onclick={onnavigate}>{text}</a>
{:else}
  {text}
{/if}
