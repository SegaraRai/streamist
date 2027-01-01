<script lang="ts">
  import { style } from "stillwind/svelte";

  import Artwork from "#lib/ui/Artwork.svelte";

  import type { MenuSubject } from "./menu-sheet-subject.ts";

  let {
    subject,
  }: {
    subject: MenuSubject | undefined;
  } = $props();
</script>

<!-- Top of a menu shown as a bottom sheet: the grabber to pull it by, and the item it acts on. -->
<span {...style("mx-auto mb-2 h-1 w-9 bg-muted/50 rounded-full")} aria-hidden="true"></span>
{#if subject}
  <div
    {...style("flex mb-2 min-w-0 px-3 pt-1 pb-3 items-center gap-3 text-left border-line border-b")}
  >
    {#if subject.artwork}
      <Artwork {...subject.artwork} size="row" />
    {/if}
    <span {...style("grid min-w-0 gap-0.5")}>
      <strong {...style("line-clamp-2 leading-tight")}>
        {subject.title}
      </strong>
      {#if subject.subtitle}
        <small {...style("truncate text-sm text-muted")}>
          {subject.subtitle}
        </small>
      {/if}
    </span>
  </div>
{/if}
