<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  let {
    title,
    description,
    actions,
    class: className,
    style: inline,
    children,
    ...attributes
  }: Omit<HTMLAttributes<HTMLElement>, "class" | "style" | "title"> &
    StyleProps & {
      title: string;
      description?: string;
      actions?: Snippet;
      children: Snippet;
    } = $props();
</script>

<section
  {...attributes}
  {...style("settings-section", style.forward({ class: className, style: inline ?? null }))}
>
  <div {...style("settings-heading-row")}>
    <div {...style("min-w-0 flex-1")}>
      <h2 {...style("settings-section-title")}>
        {title}
      </h2>
      {#if description}
        <p {...style("settings-section-description")}>
          {description}
        </p>
      {/if}
    </div>
    {#if actions}
      <div {...style("flex-none max-split:self-start")}>
        {@render actions()}
      </div>
    {/if}
  </div>
  {@render children()}
</section>
