<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { shown } from "#lib/loading/load.ts";
  import { useLoaded } from "#lib/loading/loaded.svelte.ts";
  import MenuLoading from "#lib/loading/MenuLoading.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  // The likest names; the others are found with the dialog.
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
    /** Opens the dialog to find others, given those to offer first. */
    onother: (near: readonly Target[]) => void;
  } = $props();

  const app = useApp();
  const answer = useLoaded(
    () => id,
    () => app.library.mergeTargets(kind, id),
    () => app.library.version,
  );

  /** How many there are besides this one, if known. */
  const others = $derived(
    app.library.server.counts && Math.max(0, app.library.server.counts[kind] - 1),
  );
  const targets: readonly Target[] | null = $derived(shown(answer.state));
</script>

<!-- One more leads to the others. -->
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
