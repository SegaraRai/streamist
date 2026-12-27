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
    /** Recent search queries, most recent first. */
    searches: string[];
    /** Called when a query is selected; `byKey` is true when activated via keyboard. */
    onchoose: (search: string, byKey: boolean) => void;
    onremove: (search: string) => void;
    onclear: () => void;
    /** Called to restore focus after the last search entry is removed or history is cleared. */
    onempty: () => void;
  } = $props();

  let list = $state<HTMLUListElement>();

  /** Focuses the query button (`control = 0`) or remove button (`control = 1`) of the row at `index`. */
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
    // Restore focus to the adjacent row's remove button after the removed row unmounts.
    if (searches.length) {
      focusRow(Math.min(index, searches.length - 1), 1);
    } else {
      onempty();
    }
  }

  // Override bottom margin since rows have built-in vertical padding; keeping headingRow as a base
  // style allows `"mb-2"` to take precedence over the shared class margin.
  const headingRow = style("section-heading-row");
</script>

<section {...style("mt-8 max-w-player-column")} aria-labelledby="recent-searches-title">
  <header {...style(headingRow, "mb-2")}>
    <h2 id="recent-searches-title">
      {$t`Recent searches`}
    </h2>
    <!-- Align the clear button slightly right to match the outer edge of the row remove buttons. -->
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
  <!-- Extend rows horizontally with negative margins so row icons align with the header text. -->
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
