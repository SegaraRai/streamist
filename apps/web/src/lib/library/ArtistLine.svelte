<script lang="ts">
  import type { ArtistCreditView } from "@streamist/client";
  import { artistLineParts } from "@streamist/core/library";
  import { style, type StyleProps } from "stillwind/svelte";

  import { collectionPath } from "#lib/library/collection-ref.ts";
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
    /** The artist line as one name, shown where the credits do not say who performed. */
    text: string;
    credits?: readonly ArtistCreditView[] | undefined;
    /** The artist the whole line links to where the credits do not say who performed. */
    artistId?: string | undefined;
    onnavigate?: (event: MouseEvent) => void;
  } = $props();

  // Each performer links to its own page; the joins between them ("feat.", "&") are text.
  const href = (id: string) =>
    app.client.href(
      collectionPath({
        kind: "artist",
        id,
      }),
    );

  const parts = $derived(artistLineParts(credits ?? []));
  const link = $derived(style("link-muted", style.forward({ class: className, style: inline })));
</script>

<!-- Inline, so that the element around it decides how the line wraps or truncates. -->
{#if parts.length}
  {#each parts as part, index (`${part.credit.artistId}-${String(index)}`)}
    {part.join}<a {...link} href={href(part.credit.artistId)} onclick={onnavigate}>{part.name}</a>
  {/each}
{:else if artistId}
  <a {...link} href={href(artistId)} onclick={onnavigate}>{text}</a>
{:else}
  {text}
{/if}
