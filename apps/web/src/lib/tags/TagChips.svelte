<script lang="ts">
  import type { TagView } from "@streamist/client";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  import { searchPath, tagQuery } from "./tag-search.ts";

  const app = useApp();
  const client = app.client;

  let {
    tags,
    compact = false,
  }: {
    tags: readonly TagView[];
    compact?: boolean;
  } = $props();
</script>

{#if tags.length}
  <ul
    {...style("flex min-w-0 flex-wrap gap-1.5 list-none", {
      "data-[compact=true]:": "overflow-hidden flex-nowrap gap-1",
    })}
    data-compact={compact}
    aria-label={$t`Tags`}
  >
    {#each tags as tag (tag.id)}
      <li {...style("min-w-0")}>
        <a
          {...style(
            "block truncate max-w-48 px-2.5 py-0.5 text-xs text-muted bg-raised rounded-full border border-line",
            "actionable:afvh:text-ink actionable:afvh:border-accent",
            { "data-[compact=true]:": "px-1.5 py-0 text-[0.68rem] -outline-offset-2" },
          )}
          data-compact={compact}
          href={client.href(searchPath(tagQuery(tag.name)))}
        >
          {tag.name}
        </a>
      </li>
    {/each}
  </ul>
{/if}
