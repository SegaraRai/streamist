<script lang="ts">
  import { TEXT_MAX_LENGTH } from "@streamist/core/text";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  let {
    aliases = $bindable(),
    draft = $bindable(""),
    id,
    artistName = "",
  }: {
    aliases: string[];
    draft?: string;
    id: string;
    /** Canonical artist name; kept out of aliases to avoid redundant entries. */
    artistName?: string;
  } = $props();

  function add() {
    const trimmed = draft.trim();
    if (!trimmed) {
      return;
    }
    const canonical = artistName.trim();
    if (trimmed !== canonical && !aliases.includes(trimmed)) {
      aliases = [...aliases, trimmed];
    }
    draft = "";
  }

  function remove(alias: string) {
    aliases = aliases.filter((candidate) => candidate !== alias);
  }
</script>

<fieldset {...style("grid min-w-0 p-4 gap-3 rounded-ui-md border border-line")}>
  <legend {...style("px-1.5 text-ink font-bold")}>
    {$t`Aliases`}
  </legend>
  <p {...style("text-sm text-muted")}>
    {$t`Other names used when searching and matching artist tags on import.`}
  </p>
  {#if aliases.length}
    <ul {...style("flex flex-wrap gap-1.5 list-none")}>
      {#each aliases as alias (alias)}
        <li
          {...style(
            "flex py-0.5 pr-1 pl-2.5 items-center gap-1 text-sm bg-raised rounded-full border border-line",
          )}
        >
          <span {...style("truncate max-w-56")}>
            {alias}
          </span>
          <button
            {...style(
              "grid size-5 place-items-center text-muted bg-transparent rounded-full actionable:ah:text-danger actionable:ah:bg-hover",
            )}
            type="button"
            aria-label={$t`Remove alias ${alias}`}
            onclick={() => {
              remove(alias);
            }}
          >
            <span {...style("icon-lucide--x text-xs")} aria-hidden="true"></span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  <div {...style("flex items-center gap-2")}>
    <input
      {id}
      {...style("flex-1 form-control")}
      type="text"
      maxlength={TEXT_MAX_LENGTH}
      placeholder={$t`Add an alias…`}
      aria-label={$t`Add an alias`}
      bind:value={draft}
      onkeydown={(event) => {
        // While composing, Enter accepts what the input method suggests.
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          add();
        }
      }}
    />
    <button
      {...style("button-secondary button-fit")}
      type="button"
      disabled={!draft.trim()}
      onclick={add}
    >
      {$t`Add`}
    </button>
  </div>
</fieldset>
