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
  let focused = $state(false);
  /** The suggestion the arrow keys are on, or -1 for what was typed. */
  let active = $state(-1);
  const keys = $derived(new Set(names.map(tagNameKey)));
  /** Tags the item does not have yet that match what is typed, those that start with it first. */
  const suggestions = $derived.by(() => {
    const typed = tagNameKey(draft.trim());
    if (!typed) {
      return [];
    }
    return app.library.tags
      .filter((tag) => !keys.has(tagNameKey(tag.name)) && tagNameKey(tag.name).includes(typed))
      .toSorted(
        (left, right) =>
          Number(!tagNameKey(left.name).startsWith(typed)) -
            Number(!tagNameKey(right.name).startsWith(typed)) ||
          left.name.localeCompare(right.name),
      )
      .slice(0, 8);
  });
  const showSuggestions = $derived(focused && suggestions.length > 0);

  function choose(name: string) {
    draft = name;
    add();
  }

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
  <div {...style("flex gap-2")}>
    <input
      {...style("min-w-0 flex-1 form-control")}
      role="combobox"
      aria-label={$t`Tag name`}
      aria-autocomplete="list"
      aria-expanded={showSuggestions}
      aria-controls={`${id}-tag-suggestions`}
      aria-activedescendant={showSuggestions && active >= 0
        ? `${id}-tag-suggestion-${String(active)}`
        : undefined}
      autocomplete="off"
      maxlength={TAG_NAME_MAX_LENGTH}
      placeholder={$t`Instrumental, BGM, ASMR…`}
      bind:value={draft}
      oninput={() => {
        // What is typed changed: the arrow keys start over.
        active = -1;
        focused = true;
      }}
      onfocus={() => {
        focused = true;
      }}
      onblur={() => {
        focused = false;
      }}
      onkeydown={(event) => {
        if (event.isComposing) {
          return;
        }
        if (showSuggestions && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : -1;
          active = ((active + step + 1 + suggestions.length + 1) % (suggestions.length + 1)) - 1;
        } else if (showSuggestions && event.key === "Escape") {
          // Closes the suggestions, not the dialog.
          event.preventDefault();
          event.stopPropagation();
          focused = false;
        } else if (event.key === "Enter" && draft.trim()) {
          // A name adds a tag; an empty field leaves Enter to save the form.
          event.preventDefault();
          const suggestion = suggestions[active];
          if (suggestion) {
            choose(suggestion.name);
          } else {
            add();
          }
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
  {#if showSuggestions}
    <ul
      {...style(
        "grid -mt-2 p-1 gap-0.5 list-none bg-raised rounded-ui-md border border-line shadow-soft",
      )}
      id={`${id}-tag-suggestions`}
      role="listbox"
      aria-label={$t`Matching tags`}
    >
      {#each suggestions as tag, index (tag.id)}
        <!-- Chosen with the pointer before the field loses the focus. -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
          {...style(
            "px-2.5 py-1.5 text-sm rounded-ui-sm cursor-pointer aria-selected:bg-hover actionable:ah:bg-hover",
          )}
          id={`${id}-tag-suggestion-${String(index)}`}
          role="option"
          aria-selected={index === active}
          onmousedown={(event) => {
            event.preventDefault();
          }}
          onclick={() => {
            choose(tag.name);
          }}
        >
          {tag.name}
        </li>
      {/each}
    </ul>
  {/if}
</fieldset>
