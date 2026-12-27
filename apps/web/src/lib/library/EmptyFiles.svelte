<script lang="ts">
  import { style } from "stillwind/svelte";

  let {
    kind,
    label,
  }: {
    kind: "image" | "attachment";
    label: string;
  } = $props();
</script>

<!-- Only says that there is nothing. What takes files is a band with a dashed border (`drop-band`). -->
<div
  {...style(
    "grid min-h-24 px-5 py-4 place-content-center gap-1.5 text-center text-muted rounded-ui-lg border border-line",
  )}
>
  <span
    {...style(
      "mx-auto text-2xl",
      {
        image: "icon-lucide--images",
        attachment: "icon-lucide--file-text",
      }[kind],
    )}
  ></span>
  <p>
    {label}
  </p>
</div>
