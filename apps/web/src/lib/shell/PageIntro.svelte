<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  import type { PageHeaderArtwork } from "./page-header.svelte";
  import PageHeaderSource from "./PageHeaderSource.svelte";

  let {
    title,
    eyebrow,
    description,
    artwork,
    actions,
    class: className,
    style: inline,
    ...attributes
  }: Omit<HTMLAttributes<HTMLElement>, "class" | "style" | "title"> &
    StyleProps & {
      title: string;
      /** What kind of page this is, shown above the title once it scrolls away. */
      eyebrow?: string;
      description?: string | undefined;
      artwork?: PageHeaderArtwork | undefined;
      /** In the order of a wide screen, with the main action last. */
      actions?: Snippet;
    } = $props();
</script>

<PageHeaderSource
  {title}
  {artwork}
  {...attributes}
  {...style(
    "mb-8",
    actions && "flex items-end justify-between gap-8 max-split:grid",
    style.forward({ class: className, style: inline ?? null }),
  )}
>
  <div {...style("min-w-0")}>
    {#if eyebrow}
      <span {...style("sr-only")}>{eyebrow}</span>
    {/if}
    <h1 {...style("display-title")}>{title}</h1>
    {#if description}
      <p {...style("page-lead")}>{description}</p>
    {/if}
  </div>
  {#if actions}
    <!-- The main action comes last and stays at the edge the row is aligned to: the right one beside
         the title, the left one below it on a phone. -->
    <div
      {...style(
        "flex flex-none flex-wrap items-center gap-2.5 max-split:flex-row-reverse max-split:justify-end max-split:justify-self-start",
      )}
    >
      {@render actions()}
    </div>
  {/if}
</PageHeaderSource>
