<!-- Dims the page behind an open side panel, and closes the panel when pressed. -->
<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";

  import type { DrawerMotion } from "./drawer-motion.svelte.ts";

  let {
    motion,
    label,
    hidden,
    onclose,
    class: className,
    style: inline,
  }: StyleProps & {
    motion: DrawerMotion;
    label: string;
    hidden: boolean;
    onclose: () => void;
  } = $props();
</script>

<button
  {...style(
    "fixed inset-0 hidden bg-black/55 backdrop-blur-xs drawer-scrim",
    {
      "--drawer-progress": motion.progress,
      "--drawer-settle-duration": `${motion.settleDuration}ms`,
    },
    style.forward({ class: className, style: inline }),
  )}
  type="button"
  aria-label={label}
  data-tooltip=""
  data-visible={motion.visible}
  data-dragging={motion.dragging}
  {hidden}
  onclick={onclose}
></button>
