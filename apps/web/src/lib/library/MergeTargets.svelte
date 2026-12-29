<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useKept } from "#lib/loading/answers.svelte.ts";
  import { shown } from "#lib/loading/load.ts";
  import MenuLoading from "#lib/loading/MenuLoading.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  // Show the most similar names inline; other targets can be searched in the dialog.
  const NEAR = 5;

  interface Target {
    id: string;
    title: string;
  }

  let {
    kind,
    id,
    onselect,
    onother,
  }: {
    kind: "album" | "artist";
    /** The album or artist to merge into another. */
    id: string;
    onselect: (target: Target) => void;
    /** Opens the merge dialog with the initial candidate list. */
    onother: (near: readonly Target[]) => void;
  } = $props();

  const app = useApp();

  const answer = useKept(() => app.library.mergeTargets(kind, id));

  /** Number of other collections of this kind, if known. */
  const others = $derived(app.library.counts && Math.max(0, app.library.counts[kind] - 1));
  const targets: readonly Target[] | null = $derived(shown(answer.state));
</script>

<!-- Extra placeholder row for the "Other ..." trigger item. -->
<MenuLoading of={answer} rows={Math.min(NEAR + 1, others ?? NEAR + 1)} />
{#if targets}
  {#each targets.slice(0, NEAR) as target (target.id)}
    <button
      {...style("action-menu-item")}
      type="button"
      onclick={() => {
        onselect(target);
      }}
    >
      <span {...style("icon-lucide--merge")}></span>
      <span {...style("truncate")}>
        {target.title}
      </span>
    </button>
  {:else}
    <p {...style("px-3 py-2 text-sm text-muted")}>
      {kind === "album" ? $t`There are no other albums.` : $t`There are no other artists.`}
    </p>
  {/each}
  {#if targets.length > NEAR}
    {const near = $derived(targets)}
    <div {...style("action-menu-divider")} role="separator"></div>
    <button
      {...style("action-menu-item")}
      type="button"
      onclick={() => {
        onother(near);
      }}
    >
      <span {...style("icon-lucide--list-filter")}></span>
      {kind === "album" ? $t`Other albums` : $t`Other artists`}
    </button>
  {/if}
{/if}
