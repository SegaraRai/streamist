<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import type { MergeTarget } from "#lib/library/library-reader.ts";
  import { useKept } from "#lib/loading/answers.svelte.ts";
  import { shown } from "#lib/loading/load.ts";
  import MenuLoading from "#lib/loading/MenuLoading.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  // Show the most similar names inline; other targets can be searched in the dialog.
  const NEAR = 5;

  let {
    kind,
    id,
    onselect,
    onother,
  }: {
    kind: "album" | "artist";
    /** The album or artist to merge into another. */
    id: string;
    onselect: (target: MergeTarget) => void;
    /** Opens the merge dialog with the initial candidate list. */
    onother: (near: readonly MergeTarget[]) => void;
  } = $props();

  const app = useApp();

  const answer = useKept(() => app.library.mergeTargets(kind, id));

  /** Number of other collections of this kind, if known. */
  const others = $derived(app.library.counts && Math.max(0, app.library.counts[kind] - 1));
  const targets: readonly MergeTarget[] | null = $derived(shown(answer.state));
  const hasOthers = $derived((targets?.length ?? others ?? Infinity) > NEAR);
</script>

<!-- A fixed width keeps the menu from resizing once the names have loaded. -->
<div {...style("grid w-72 max-w-full touch:w-full")}>
  <MenuLoading of={answer} rows={Math.min(NEAR, others ?? NEAR)} detailed={kind === "album"} />
  {#if targets}
    {#each targets.slice(0, NEAR) as target (target.id)}
      <button
        {...style("action-menu-item")}
        type="button"
        onclick={() => {
          onselect(target);
        }}
      >
        <span {...style("icon-lucide--merge flex-none")}></span>
        <span {...style("grid min-w-0")}>
          <span {...style("truncate")}>
            {target.title}
          </span>
          {#if target.artist}
            <span {...style("truncate text-xs text-muted")}>
              {target.artist}
            </span>
          {/if}
        </span>
      </button>
    {:else}
      <p {...style("px-3 py-2 text-sm text-muted")}>
        {kind === "album" ? $t`There are no other albums.` : $t`There are no other artists.`}
      </p>
    {/each}
  {/if}
  {#if hasOthers}
    <div {...style("action-menu-divider")} role="separator"></div>
    <button
      {...style("action-menu-item")}
      type="button"
      onclick={() => {
        onother(targets ?? []);
      }}
    >
      <span {...style("icon-lucide--list-filter")}></span>
      {kind === "album" ? $t`Other albums` : $t`Other artists`}
    </button>
  {/if}
</div>
