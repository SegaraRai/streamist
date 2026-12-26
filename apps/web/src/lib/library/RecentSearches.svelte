<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { tick } from "svelte";

  import {
    arrowItem,
    arrowTarget,
    onListEntry,
    passToNeighbour,
    type ListEntry,
  } from "#lib/ui/arrow-focus.ts";

  let {
    searches,
    onchoose,
    onremove,
    onclear,
    onempty,
  }: {
    /** The latest first. */
    searches: string[];
    /** Also says whether a key chose it, rather than a pointer. */
    onchoose: (search: string, byKey: boolean) => void;
    onremove: (search: string) => void;
    onclear: () => void;
    /** Takes the focus once the last search is gone. */
    onempty: () => void;
  } = $props();

  let list = $state<HTMLUListElement>();

  /** Focuses the text of a row, or with `control` 1 the button that removes it. */
  function focusRow(index: number, control = 0) {
    list?.children[index]?.querySelectorAll("button")[control]?.focus();
  }

  function enter({ key }: ListEntry) {
    focusRow(["ArrowUp", "PageUp", "End"].includes(key) ? searches.length - 1 : 0);
  }

  function keyDown(event: KeyboardEvent & { currentTarget: HTMLElement }) {
    const row = arrowItem(event, "li");
    if (!row) {
      return;
    }
    const at = [...event.currentTarget.children].indexOf(row);
    const control = [...row.querySelectorAll("button")].indexOf(event.target as HTMLButtonElement);
    const index = arrowTarget(event.key, at, { count: searches.length });
    if (index !== undefined) {
      event.preventDefault();
      focusRow(index, control);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      focusRow(at, event.key === "ArrowRight" ? 1 : 0);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      passToNeighbour(event, event.currentTarget, row);
    }
  }

  async function remove(index: number) {
    onremove(searches[index]!);
    await tick();
    // The button that had the focus is gone with its row; the next one takes its place.
    if (searches.length) {
      focusRow(Math.min(index, searches.length - 1), 1);
    } else {
      onempty();
    }
  }

  // The rows below have space of their own above their text. As the base, the shared style yields
  // to what is set here; in one string its own margin would win.
  const headingRow = style("section-heading-row");
</script>

<section {...style("mt-8 max-w-player-column")} aria-labelledby="recent-searches-title">
  <header {...style(headingRow, "mb-2")}>
    <h2 id="recent-searches-title">
      {$t`Recent searches`}
    </h2>
    <!-- A little past the crosses below, whose round buttons and rows reach further out. -->
    <button
      {...style("-mr-1 p-0 text-xs bg-transparent link-muted")}
      type="button"
      onclick={() => {
        onclear();
        onempty();
      }}
    >
      {$t`Clear history`}
    </button>
  </header>
  <!-- The rows reach out to both sides, so that their icons line up with the header's text. -->
  <ul
    {@attach onListEntry(enter)}
    bind:this={list}
    {...style("-mr-3.5 -ml-2.25 p-0 list-none max-split:-mr-3.25")}
    data-list="searches"
    onkeydown={keyDown}
  >
    {#each searches as item, index (item)}
      <li
        {...style(
          "flex items-center rounded-ui-md transition-colors or(hover,has-[:focus-visible]):bg-row-hover",
        )}
      >
        <button
          {...style(
            "flex min-h-12 min-w-0 px-2 flex-1 items-center gap-3 text-left bg-transparent focus-visible:-outline-offset-2",
          )}
          type="button"
          onclick={(event) => {
            onchoose(item, event.detail === 0);
          }}
        >
          <span {...style("icon-lucide--history flex-none text-muted")}></span>
          <span {...style("truncate")}>{item}</span>
        </button>
        <button
          {...style("button-icon focus-visible:-outline-offset-2")}
          type="button"
          aria-label={$t`Remove ${item}`}
          onclick={() => {
            void remove(index);
          }}
        >
          <span {...style("icon-lucide--x")}></span>
        </button>
      </li>
    {/each}
  </ul>
</section>
