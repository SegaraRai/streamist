<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  type Props = Omit<HTMLAttributes<HTMLElement>, "class" | "style" | "title"> &
    StyleProps & {
      title: string;
      description?: string;
      actions?: Snippet;
      children: Snippet;
    };

  let {
    title,
    description,
    actions,
    class: className,
    style: inline,
    children,
    ...attributes
  }: Props = $props();
</script>

<section
  {...attributes}
  {...style("settings-section", style.forward({ class: className, style: inline }))}
>
  {#if actions}
    <div {...style("settings-heading-row")}>
      <div {...style("min-w-0 flex-1")}>
        <h2 {...style("settings-section-title")}>{title}</h2>
        {#if description}
          <p {...style("settings-section-description")}>{description}</p>
        {/if}
      </div>
      <div {...style("flex-none not-max-sm:mb-4 max-sm:self-start")}>
        {@render actions()}
      </div>
    </div>
  {:else}
    <h2 {...style("settings-section-title")}>{title}</h2>
    {#if description}
      <p {...style("settings-section-description")}>{description}</p>
    {/if}
  {/if}
  {@render children()}
</section>
