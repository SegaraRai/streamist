<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import type { CreditDraft } from "#lib/library/credits.ts";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();

  let {
    credits = $bindable(),
    id,
  }: {
    credits: CreditDraft[];
    id: string;
  } = $props();

  let nextKey = 0;

  function addCredit() {
    credits = [
      ...credits,
      {
        key: `${id}-credit-${nextKey++}`,
        artistId: app.artists()[0]?.id ?? "",
        role: "primary",
      },
    ];
  }

  function removeCredit(key: string) {
    credits = credits.filter((credit) => credit.key !== key);
  }
</script>

<fieldset {...style("grid min-w-0 p-4 gap-3 rounded-ui-md border border-line")}>
  <legend {...style("px-1.5 text-ink font-bold")}>{$t`Credits`}</legend>
  {#each credits as credit (credit.key)}
    <div
      {...style(
        "grid grid-cols-[minmax(10rem,1fr)_minmax(10rem,1fr)_2.5rem] items-end gap-3 max-sm:grid-cols-[minmax(0,1fr)_2.5rem]",
      )}
    >
      <label {...style("form-field max-sm:col-span-full")}>
        <span>{$t`Artist`}</span>
        <select {...style("form-control")} bind:value={credit.artistId} required>
          <option value="" disabled>{$t`Choose an artist`}</option>
          {#each app.artists() as artist}
            <option value={artist.id}>{artist.title}</option>
          {/each}
        </select>
      </label>
      <label {...style("form-field")}>
        <span>{$t`Role`}</span>
        <input
          {...style("form-control")}
          bind:value={credit.role}
          list={`${id}-credit-roles`}
          maxlength="256"
          placeholder={$t`Composer, producer, performer…`}
          required
        />
      </label>
      <button
        {...style(
          "mb-px text-muted bg-transparent button-icon-shape actionable:ah:text-danger actionable:ah:bg-hover",
        )}
        type="button"
        onclick={() => removeCredit(credit.key)}
        aria-label={$t`Remove ${
          app.artists().find((artist) => artist.id === credit.artistId)?.title ??
          $t`Choose an artist`
        } from credits`}
      >
        <span {...style("icon-lucide--trash-2")} aria-hidden="true"></span>
      </button>
    </div>
  {/each}
  <datalist id={`${id}-credit-roles`}>
    <option value="primary">{$t`Primary artist`}</option>
    <option value="featured">{$t`Featured artist`}</option>
    <option value="composer">{$t`Composer`}</option>
    <option value="producer">{$t`Producer`}</option>
    <option value="performer">{$t`Performer`}</option>
  </datalist>
  <button {...style("button-secondary button-fit")} type="button" onclick={addCredit}>
    <span {...style("icon-lucide--plus")} aria-hidden="true"></span>
    {$t`Add contributor`}
  </button>
</fieldset>
