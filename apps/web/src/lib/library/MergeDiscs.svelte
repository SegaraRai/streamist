<script lang="ts">
  import { mergeDiscs, type DiscNumberChange } from "@streamist/core/library";
  import { LIMITS } from "@streamist/core/limits";
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import type { ListedDisc } from "./album-discs.ts";

  let {
    source,
    target,
    changes,
    disabled = false,
    onchange,
  }: {
    /** Discs of the source album being merged. */
    source: readonly ListedDisc[];
    /** Discs of the target album being retained. */
    target: readonly ListedDisc[];
    /** Target disc number mapping for each disc in `source`. */
    changes: readonly DiscNumberChange[];
    disabled?: boolean;
    onchange: (change: DiscNumberChange) => void;
  } = $props();

  const rows = $derived(
    source.map((disc) => ({
      ...disc,
      to: changes.find(({ from }) => from === disc.discNumber)?.to ?? disc.discNumber,
    })),
  );
  const lost = $derived(mergeDiscs(target, source, changes).lost);
</script>

<section {...style("action-details-card")}>
  <h3 {...style("text-sm font-semibold")}>
    {$t`Disc numbers`}
  </h3>
  <p {...style("text-sm text-muted")}>
    {$t`Target disc number for each disc. Its title and catalog number move with it.`}
  </p>
  <ul {...style("grid gap-3 list-none")}>
    {#each rows as { discNumber, title, catalog, tracks, to } (discNumber)}
      <li {...style("grid gap-1")}>
        <label {...style("flex items-center justify-between gap-3 text-sm")}>
          <span {...style("min-w-0")}>
            <span {...style("block truncate")}>
              {[$t`Disc ${String(discNumber)}`, title].filter(Boolean).join(" · ")}
            </span>
            <span {...style("block truncate text-xs text-muted")}>
              {[$plural(tracks.length, { one: "# track", other: "# tracks" }), catalog]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
          <span {...style("flex flex-none items-center gap-2")}>
            <span {...style("icon-lucide--arrow-right text-muted")} aria-hidden="true"></span>
            <span {...style("w-20")}>
              <input
                {...style("form-control")}
                type="number"
                min="1"
                max={LIMITS.trackNumber}
                required
                {disabled}
                value={to}
                oninput={({ currentTarget }) => {
                  // An empty or invalid number is left to the form's own validation.
                  if (currentTarget.validity.valid) {
                    onchange({ from: discNumber, to: currentTarget.valueAsNumber });
                  }
                }}
              />
            </span>
          </span>
        </label>
        {#if target.some((disc) => disc.discNumber === to)}
          <p {...style("text-xs text-muted")}>
            {$t`Merges into target disc ${String(to)}`}
          </p>
        {/if}
      </li>
    {/each}
  </ul>
  {#if lost.length}
    <div {...style("text-sm")}>
      <h4 {...style("text-danger font-semibold")}>
        {$t`Not carried over`}
      </h4>
      <ul {...style("list-none")}>
        {#each lost as disc}
          <li>
            {[$t`Disc ${String(disc.discNumber)}`, disc.title, disc.catalog]
              .filter(Boolean)
              .join(" · ")}
          </li>
        {/each}
      </ul>
    </div>
  {/if}
</section>
