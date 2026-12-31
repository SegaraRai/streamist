<script lang="ts">
  import { TEXT_MAX_LENGTH } from "@streamist/core/text";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import type { DiscDrafts } from "./album-discs.ts";

  let {
    discs = $bindable(),
    numbers,
  }: {
    discs: DiscDrafts;
    /** Disc numbers present on the album's tracks (any additional discs in `discs` are also shown). */
    numbers: readonly number[];
  } = $props();

  const listed = $derived(
    [...new Set([...numbers, ...Object.keys(discs).map(Number)])].toSorted(
      (left, right) => left - right,
    ),
  );

  function change(discNumber: number, values: Partial<DiscDrafts[number]>) {
    discs = {
      ...discs,
      [discNumber]: {
        title: "",
        catalog: "",
        ...discs[discNumber],
        ...values,
      },
    };
  }
</script>

{#if listed.length}
  <fieldset {...style("grid min-w-0 p-4 gap-3 rounded-ui-md border border-line")}>
    <legend {...style("px-1.5 text-ink font-bold")}>
      {$t`Discs`}
    </legend>
    {#each listed as discNumber (discNumber)}
      {const number = $derived(String(discNumber))}
      <div {...style("grid gap-1.5")}>
        <span {...style("text-sm text-muted")}>
          {$t`Disc ${String(discNumber)}`}
        </span>
        <div {...style("grid gap-2 split:grid-cols-2")}>
          <input
            {...style("form-control")}
            maxlength={TEXT_MAX_LENGTH}
            placeholder={$t`Title`}
            aria-label={$t`Title of disc ${number}`}
            value={discs[discNumber]?.title ?? ""}
            oninput={({ currentTarget }) => {
              change(discNumber, {
                title: currentTarget.value,
              });
            }}
          />
          <input
            {...style("form-control")}
            maxlength={TEXT_MAX_LENGTH}
            placeholder={$t`Catalog number`}
            aria-label={$t`Catalog number of disc ${number}`}
            value={discs[discNumber]?.catalog ?? ""}
            oninput={({ currentTarget }) => {
              change(discNumber, {
                catalog: currentTarget.value,
              });
            }}
          />
        </div>
      </div>
    {/each}
  </fieldset>
{/if}
