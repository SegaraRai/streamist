<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  import type { PageHeaderArtwork } from "./page-header.svelte";
  import PageHeaderSource from "./PageHeaderSource.svelte";

  type Props = Omit<HTMLAttributes<HTMLElement>, "class" | "style" | "title"> &
    StyleProps & {
      title: string;
      /** What kind of page this is, shown above the title once it scrolls away. */
      eyebrow?: string;
      description?: string;
      artwork?: PageHeaderArtwork;
      actions?: Snippet;
    };

  let {
    title,
    eyebrow,
    description,
    artwork,
    actions,
    class: className,
    style: inline,
    ...attributes
  }: Props = $props();
</script>

<PageHeaderSource
  {title}
  {eyebrow}
  {artwork}
  {...attributes}
  {...style(
    "mb-8",
    actions && "flex items-end justify-between gap-8 max-sm:grid",
    style.forward({ class: className, style: inline }),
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
    <div {...style("flex flex-none flex-wrap gap-2.5 max-sm:justify-self-start")}>
      {@render actions()}
    </div>
  {/if}
</PageHeaderSource>
