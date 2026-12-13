<script lang="ts">
  import { MAX_TAGS_PER_ITEM, TAG_NAME_MAX_LENGTH, tagNameKey } from "@streamist/core";
  import { t, Trans } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();

  let {
    names = $bindable(),
    id,
    inherited = [],
  }: {
    /** Tag names, in order. Names without a tag become new tags when the dialog saves. */
    names: string[];
    id: string;
    /** Names shown as already applying, such as an album's tags on one of its tracks. */
    inherited?: readonly string[];
  } = $props();

  let draft = $state("");
  const keys = $derived(new Set(names.map(tagNameKey)));
  const suggestions = $derived(app.library.tags.filter((tag) => !keys.has(tagNameKey(tag.name))));

  function add() {
    const name = draft.trim();
    if (!name || names.length >= MAX_TAGS_PER_ITEM) {
      return;
    }
    if (!keys.has(tagNameKey(name))) {
      const existing = app.library.tags.find((tag) => tagNameKey(tag.name) === tagNameKey(name));
      names = [...names, existing?.name ?? name];
    }
    draft = "";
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
    <p {...style("text-muted text-sm")}>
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
  <div {...style("flex gap-2")}>
    <input
      {...style("min-w-0 flex-1 form-control")}
      aria-label={$t`Tag name`}
      list={`${id}-tag-suggestions`}
      maxlength={TAG_NAME_MAX_LENGTH}
      placeholder={$t`Instrumental, BGM, ASMR…`}
      bind:value={draft}
      onkeydown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          add();
        }
      }}
    />
    <button
      {...style("button-secondary button-fit")}
      type="button"
      disabled={!draft.trim() || names.length >= MAX_TAGS_PER_ITEM}
      onclick={add}
    >
      <span {...style("icon-lucide--plus")} aria-hidden="true"></span>
      {$t`Add tag`}
    </button>
  </div>
  <datalist id={`${id}-tag-suggestions`}>
    {#each suggestions as tag (tag.id)}
      <option value={tag.name}></option>
    {/each}
  </datalist>
</fieldset>
