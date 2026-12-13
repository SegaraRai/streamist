<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";
  import type { Snippet } from "svelte";
  import { onMount } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  import type { PageHeaderArtwork } from "./page-header.svelte";
  import { pageHeader } from "./page-header.svelte";

  type Props = Omit<HTMLAttributes<HTMLElement>, "class" | "style" | "title"> &
    StyleProps & {
      title: string;
      eyebrow?: string;
      artwork?: PageHeaderArtwork;
      children: Snippet;
    };

  let {
    title,
    eyebrow,
    artwork,
    class: className,
    style: inline,
    children,
    ...attributes
  }: Props = $props();

  const owner = Symbol("page-header-source");
  let element = $state<HTMLElement>();

  $effect(() => {
    pageHeader.update(owner, { title, eyebrow, artwork });
  });

  onMount(() => {
    pageHeader.register(owner, { title, eyebrow, artwork });
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const appHeader = document.querySelector<HTMLElement>("[data-app-header]");
        if (!element || !appHeader) {
          return;
        }
        pageHeader.setSourceVisible(
          owner,
          element.getBoundingClientRect().bottom > appHeader.getBoundingClientRect().bottom,
        );
      });
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update, { passive: true });
    const resizeObserver = new ResizeObserver(update);
    if (element) {
      resizeObserver.observe(element);
    }
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      resizeObserver.disconnect();
      pageHeader.unregister(owner);
    };
  });
</script>

<header
  bind:this={element}
  {...attributes}
  {...style(style.forward({ class: className, style: inline }))}
>
  {@render children()}
</header>
