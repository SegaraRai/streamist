<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style, type StyleProps } from "stillwind/svelte";

  let {
    onclick,
    class: className,
    style: inline,
  }: StyleProps & {
    onclick: () => void;
  } = $props();
</script>

<button
  {...style(
    "inline-flex min-h-11 px-4 items-center gap-2 text-sm font-semibold whitespace-nowrap bg-surface/85 rounded-full border border-line shadow-soft backdrop-blur-xl actionable:ah:bg-[linear-gradient(var(--hover),var(--hover))]",
    style.forward({ class: className, style: inline }),
  )}
  type="button"
  {onclick}
>
  <span {...style("icon-lucide--refresh-cw")}></span>
  {$t`Sync lyrics`}
</button>
