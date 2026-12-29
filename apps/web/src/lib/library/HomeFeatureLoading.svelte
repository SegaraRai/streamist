<script lang="ts">
  import { style } from "stillwind/svelte";

  /** Number of recent tracks shown below the resumed track. */
  let { others }: { others: number } = $props();

  const root = style.ref("home-loading");
  const compact = style.when(root.at("width < 36rem"));
</script>

<!-- Skeleton placeholder for the resume track and recently played tracks. -->
<div {...style(root, root.asContainer("inline-size"))} aria-busy="true">
  <div {...style("mb-4 home-feature", { [compact]: "home-feature-compact" })}>
    <div {...style("grid gap-4 home-copy", { [compact]: "home-copy-compact" })}>
      <span {...style("h-12 w-4/5 bg-white/12 rounded-full")}></span>
      <span {...style("h-4 w-1/2 bg-white/12 rounded-full")}></span>
      <span {...style("mt-3 h-10 w-32 bg-white/12 rounded-ui-sm")}></span>
    </div>
  </div>
  {#if others > 0}
    <div
      {...style("grid pb-3 grid-cols-3 gap-6 border-line border-b", {
        [root.at("24rem <= width < 56.3125rem")]: "grid-cols-2",
        [root.at("width < 24rem")]: "grid-cols-1",
      })}
    >
      {#each { length: others }, index}
        <div
          {...style(
            "flex min-w-0 py-2 items-center gap-3",
            index === 2 && { [root.at("width < 56.3125rem")]: "hidden" },
            index === 1 && { [root.at("width < 24rem")]: "hidden" },
          )}
        >
          <span {...style("size-11 flex-none bg-raised rounded-artwork")}></span>
          <span {...style("flex-copy")}>
            <strong {...style("flex h-lh items-center leading-tight")}>
              <span {...style("h-3 w-3/4 bg-raised rounded-full")}></span>
            </strong>
            <small {...style("flex h-lh items-center")}>
              <span {...style("h-2.5 w-1/2 bg-raised rounded-full")}></span>
            </small>
          </span>
        </div>
      {/each}
    </div>
  {/if}
</div>
