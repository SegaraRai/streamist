<script lang="ts">
  import type { SourceFileKind } from "@streamist/core/media";
  import { style } from "stillwind/svelte";

  let { kind }: { kind: SourceFileKind } = $props();
</script>

<span
  {...style(
    "flex-none text-lg",
    {
      audio: "icon-lucide--file-audio",
      cueSheet: "icon-lucide--file-clock",
      image: "icon-lucide--file-image",
      supplemental: "icon-lucide--file-badge",
    }[kind],
  )}
  aria-hidden="true"
></span>
