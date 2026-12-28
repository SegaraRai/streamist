<script lang="ts">
  import { MAX_TAGS_PER_ITEM, tagNameKey } from "@streamist/core/library";
  import { TAG_NAME_MAX_LENGTH } from "@streamist/core/text";
  import { Trans, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useTags } from "#lib/library/watch-library.svelte.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Combobox from "#lib/ui/Combobox.svelte";

  let {
    names = $bindable(),
    id,
    inherited = [],
  }: {
    /** Assigned tag names in order; unrecognized names are created on save. */
    names: string[];
    id: string;
    /** Read-only tag names inherited from a parent entity (e.g. album tags on a track). */
    inherited?: readonly string[];
  } = $props();

  const app = useApp();
  const tags = useTags(app.library);

  const keys = $derived(new Set(names.map(tagNameKey)));
  const options = $derived(tags.all.map((tag) => ({ id: tag.id, label: tag.name })));
  /** IDs of existing tags already assigned to this item, excluded from combobox suggestions. */
  const taken = $derived(
    new Set(tags.all.filter((tag) => keys.has(tagNameKey(tag.name))).map((tag) => tag.id)),
  );

  /** Appends a tag name to the list; unrecognized names are created when the dialog saves. */
  function add(name: string) {
    const trimmed = name.trim();
    if (!trimmed || names.length >= MAX_TAGS_PER_ITEM || keys.has(tagNameKey(trimmed))) {
      return;
    }
    const existing = tags.all.find((tag) => tagNameKey(tag.name) === tagNameKey(trimmed));
    names = [...names, existing?.name ?? trimmed];
  }

  function remove(name: string) {
    names = names.filter((candidate) => candidate !== name);
  }
</script>

<fieldset {...style("grid min-w-0 p-4 gap-3 rounded-ui-md border border-line")}>
  <legend {...style("px-1.5 text-ink font-bold")}>
    {$t`Tags`}
  </legend>
  {#if inherited.length}
    <p {...style("text-sm text-muted")}>
      <Trans>
        From the album: <strong>{inherited.join(", ")}</strong>
      </Trans>
    </p>
  {/if}
  {#if names.length}
    <ul {...style("flex flex-wrap gap-1.5 list-none")}>
      {#each names as name (name)}
        <li
          {...style(
            "flex py-0.5 pr-1 pl-2.5 items-center gap-1 text-sm bg-raised rounded-full border border-line",
          )}
        >
          <span {...style("truncate max-w-48")}>
            {name}
          </span>
          <button
            {...style(
              "grid size-5 place-items-center text-muted bg-transparent rounded-full actionable:ah:text-danger actionable:ah:bg-hover",
            )}
            type="button"
            aria-label={$t`Remove tag ${name}`}
            onclick={() => {
              remove(name);
            }}
          >
            <span {...style("icon-lucide--x text-xs")} aria-hidden="true"></span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  <Combobox
    id={`${id}-tag`}
    label={$t`Tag name`}
    placeholder={$t`Instrumental, BGM, ASMR…`}
    maxlength={TAG_NAME_MAX_LENGTH}
    disabled={names.length >= MAX_TAGS_PER_ITEM}
    {options}
    exclude={taken}
    onselect={(option) => {
      add(option.label);
    }}
    oncreate={add}
  />
</fieldset>
