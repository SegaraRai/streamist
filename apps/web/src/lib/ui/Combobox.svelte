<script lang="ts" module>
  export interface ComboboxOption {
    id: string;
    label: string;
    /** Optional secondary line (e.g. an album's artist). */
    detail?: string | undefined;
    /** Additional search terms (aliases, sort names) matched alongside `label`. */
    keywords?: readonly string[];
  }
</script>

<script lang="ts">
  import { foldText, textMatcher, textPreparer, type SearchReadings } from "@streamist/core/search";
  import { Trans, t } from "lingui-for-svelte/macro";
  import { style, type StyleProps } from "stillwind/svelte";

  import { loadSearchReadings } from "#lib/search/load-readings.ts";

  import { scrollbar } from "./scrollbar.ts";

  const LIMIT = 50;

  const SEARCH_PAUSE_MS = 150;

  /** Maximum match rank for literal text matches (higher ranks are phonetic/reading matches). */
  const BY_WRITING = 4;

  let {
    id,
    label,
    options = [],
    search,
    selected,
    selectedLabel,
    exclude,
    placeholder,
    maxlength,
    required = false,
    disabled = false,
    query = $bindable(""),
    onselect,
    oncreate,
    class: className,
    style: inline,
  }: StyleProps & {
    id: string;
    /** Accessible label for the combobox input and listbox. */
    label: string;
    options?: readonly ComboboxOption[];
    /**
     * Finds the options for a text on the server, instead of among `options`, which are then those
     * to offer before anything is typed.
     */
    search?: ((query: string) => Promise<readonly ComboboxOption[]>) | undefined;
    /** Label of the selected option, in case `options` does not have it. */
    selectedLabel?: string | undefined;
    /**
     * Selected option ID displayed when not typing. Omit for add-only fields (e.g. tags) that
     * clear the input after each selection.
     */
    selected?: string | null;
    /** Option IDs already selected and excluded from suggestions. */
    exclude?: ReadonlySet<string>;
    placeholder?: string;
    maxlength?: number;
    required?: boolean;
    disabled?: boolean;
    /** Current input text. */
    query?: string;
    onselect: (option: ComboboxOption) => void;
    /** Optional callback offering to create a new item when no option matches the input exactly. */
    oncreate?: (label: string) => void;
  } = $props();

  /** Promotes the listbox to the top layer so it is not clipped by dialog overflow. */
  function popover(node: HTMLElement) {
    node.showPopover();
  }

  const normalized = (text: string) => text.trim().toLocaleLowerCase();
  const optionId = (index: number) => `${id}-option-${String(index)}`;

  let suppressFocusOpen = false;

  let input = $state<HTMLInputElement>();
  let open = $state(false);
  let typing = $state(false);
  /** Index of the highlighted row navigated to via arrow keys or mouse hover. */
  let moved = $state<number | null>(null);
  /** Lazily loaded phonetic reading lookup table for search matching. */
  let readings = $state.raw<SearchReadings | null>(null);
  /**
   * Optimistically displayed label for a newly created option while waiting for the async
   * creation to populate `options`, preventing the input from reverting to the previous selection.
   */
  let created = $state<string | null>(null);

  /**
   * Single-select mode (when `selected` is provided) displays the selected option when blurred;
   * add-only mode clears the input after each selection.
   */
  const choosing = $derived(selected !== undefined);
  /** The last option chosen, which another search may not find. */
  let chosen = $state.raw<ComboboxOption | null>(null);
  /** What `search` found last. */
  let results = $state.raw<{
    query: string;
    options: readonly ComboboxOption[];
  } | null>(null);
  /** Whether `search` is still to answer, or could not. */
  let lookup = $state<"waiting" | "failed" | null>(null);
  const known = $derived(results ? results.options : options);
  const selectedOption = $derived.by(() => {
    if (!selected) {
      return null;
    }
    const held = [chosen, ...known, ...options].find((option) => option?.id === selected);
    return (
      held ??
      (selectedLabel === undefined
        ? null
        : {
            id: selected,
            label: selectedLabel,
          })
    );
  });
  // Reuse prepared text cache across keystrokes for the lifetime of the combobox.
  const prepare = textPreparer();

  /**
   * Filtered and ranked options: exact matches first, then prefix matches, then substring/reading
   * matches. Single-select mode filters by the current input (including the selected label);
   * add-only mode lists all non-excluded options until the user types.
   */
  const found = $derived.by(() => {
    const typed = typing || choosing ? normalized(query) : "";
    const offered = known.filter((option) => !exclude?.has(option.id));
    if (!typed) {
      return offered.slice(0, LIMIT).map((option) => ({
        option,
        rank: 0,
      }));
    }
    const start = foldText(typed);
    const rankOf = textMatcher(typed, readings ?? []);
    return offered
      .map((option) => {
        const match = rankOf(prepare([option.label, ...(option.keywords ?? [])]));
        const closeness =
          normalized(option.label) === typed ? 1 : foldText(option.label).startsWith(start) ? 2 : 3;
        return { option, rank: match === 1 ? closeness : match === 0 ? 0 : match + 2 };
      })
      .filter(({ rank }) => rank !== 0)
      .toSorted(
        (left, right) =>
          left.rank - right.rank || left.option.label.localeCompare(right.option.label),
      )
      .slice(0, LIMIT);
  });
  const matches = $derived(found.map(({ option }) => option));
  /** Option matching the trimmed input case-insensitively. */
  const exactMatch = $derived(
    matches.find((option) => normalized(option.label) === normalized(query)) ?? null,
  );
  /** True when `oncreate` is provided and no existing option matches the typed text exactly. */
  const creatable = $derived(
    Boolean(oncreate) &&
      typing &&
      Boolean(query.trim()) &&
      // Until the search answers, there may be one by this name.
      (!search || results?.query === normalized(query)) &&
      !known.some((option) => normalized(option.label) === normalized(query)),
  );
  const rows = $derived(matches.length + (creatable ? 1 : 0));
  /**
   * Active row index selected on Enter. Prioritizes the "Create" row over phonetic-only matches.
   */
  const active = $derived(
    moved ?? (creatable && (found[0]?.rank ?? 0) > BY_WRITING ? matches.length : 0),
  );
  const expanded = $derived(open && rows > 0);
  /** Shown while there is nothing to choose from yet. */
  const note = $derived(open && rows === 0 && lookup !== null);
  const listId = $derived(`${id}-options`);

  // Sync input text to the selected option label whenever not actively typing.
  $effect(() => {
    if (selectedOption) {
      created = null;
    }
    if (!typing && choosing) {
      query = selectedOption?.label ?? created ?? "";
    }
  });

  function choose(index: number) {
    const option = matches[index];
    if (option) {
      created = null;
      chosen = option;
      onselect(option);
    } else if (creatable && index === matches.length) {
      const name = query.trim();
      created = choosing ? name : null;
      oncreate?.(name);
    } else {
      return;
    }
    typing = false;
    open = false;
    moved = null;
    if (!choosing) {
      query = "";
    }
  }

  /** Lazily loads phonetic readings; falls back to literal text matching if unavailable (e.g. offline). */
  async function loadReadings() {
    readings ??= await loadSearchReadings().catch(() => null);
  }

  let pause: ReturnType<typeof setTimeout> | undefined;

  /** Asks `search` for the typed text, once typing pauses. */
  function lookUp(milliseconds: number) {
    clearTimeout(pause);
    if (!search) {
      return;
    }
    const find = search;
    lookup = "waiting";
    pause = setTimeout(() => {
      const asked = normalized(query);
      if (!asked && options.length) {
        results = null;
        lookup = null;
        return;
      }
      find(query.trim()).then(
        (answer) => {
          if (asked === normalized(query)) {
            lookup = null;
            results = {
              query: asked,
              options: answer,
            };
          }
        },
        () => {
          // Typing on tries again.
          if (asked === normalized(query)) {
            lookup = "failed";
          }
        },
      );
    }, milliseconds);
  }

  $effect(() => () => {
    clearTimeout(pause);
  });

  /** Opens the listbox and highlights the currently selected option if visible. */
  function openOptions() {
    if (!open) {
      lookUp(0);
    }
    if (!open && !typing) {
      moved = Math.max(
        0,
        matches.findIndex((option) => option.id === selected),
      );
    }
    open = true;
  }

  /**
   * Commits an exact-match typed label on blur in single-select mode, or reverts the input to the
   * previously selected option.
   */
  function settle() {
    if (choosing && typing && exactMatch && exactMatch.id !== selected) {
      created = null;
      chosen = exactMatch;
      onselect(exactMatch);
    }
    open = false;
    typing = false;
  }

  function move(step: number) {
    open = true;
    moved = rows ? (active + step + rows) % rows : null;
    document.getElementById(optionId(active))?.scrollIntoView({
      block: "nearest",
    });
  }

  const field = style.ref("combobox-field");
</script>

<div
  {...style(
    style.anchorScope([field]),
    "relative min-w-0",
    style.forward({ class: className, style: inline }),
  )}
>
  <input
    bind:this={input}
    {...style(field, field.asAnchor(), "w-full form-control")}
    {id}
    type="text"
    role="combobox"
    aria-label={label}
    aria-autocomplete="list"
    aria-expanded={expanded}
    aria-controls={listId}
    aria-activedescendant={expanded ? optionId(active) : undefined}
    autocomplete="off"
    {placeholder}
    {maxlength}
    {required}
    {disabled}
    bind:value={query}
    oninput={() => {
      void loadReadings();
      lookUp(SEARCH_PAUSE_MS);
      created = null;
      typing = true;
      open = true;
      moved = null;
    }}
    onfocus={() => {
      void loadReadings();
      if (suppressFocusOpen) {
        suppressFocusOpen = false;
        return;
      }
      openOptions();
    }}
    onclick={() => {
      openOptions();
    }}
    onblur={() => {
      settle();
    }}
    onkeydown={(event) => {
      if (event.isComposing) {
        return;
      }
      switch (event.key) {
        case "ArrowDown":
        case "ArrowUp":
          event.preventDefault();
          move(event.key === "ArrowDown" ? 1 : -1);
          break;
        case "Enter":
          if (expanded) {
            event.preventDefault();
            choose(active);
          }
          break;
        case "Escape":
          if (expanded || (choosing && typing)) {
            // Close the listbox without closing an enclosing dialog, and revert single-select input.
            event.preventDefault();
            event.stopPropagation();
            open = false;
            if (choosing) {
              typing = false;
            }
          }
          break;
      }
    }}
  />
  {#if expanded}
    <ul
      {@attach popover}
      {@attach scrollbar()}
      {...style(
        field.positionAnchor(),
        "fixed inset-auto grid overflow-y-auto overscroll-contain mx-0 my-1 max-h-72 w-[anchor-size(width)] p-1 gap-0.5 list-none text-ink bg-raised rounded-ui-md border border-line shadow-soft",
        "[position-area:block-end_span-inline-end] [position-try-fallbacks:flip-block]",
      )}
      popover="manual"
      id={listId}
      role="listbox"
      aria-label={label}
    >
      {#each matches as option, index (option.id)}
        <!-- Prevent mousedown blur so clicking an option selects it before the input settles. -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
          {...style(
            "grid px-2.5 py-1.5 text-sm rounded-ui-sm cursor-pointer aria-selected:bg-hover",
          )}
          id={optionId(index)}
          role="option"
          aria-selected={index === active}
          onmousedown={(event) => {
            event.preventDefault();
          }}
          onmousemove={() => {
            moved = index;
          }}
          onclick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            choose(index);
            if (document.activeElement !== input) {
              suppressFocusOpen = true;
              input?.focus();
            }
          }}
        >
          <span {...style("truncate")}>
            {option.label}
          </span>
          {#if option.detail}
            <span {...style("truncate text-xs text-muted")}>
              {option.detail}
            </span>
          {/if}
        </li>
      {/each}
      {#if creatable}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
          {...style(
            "flex px-2.5 py-1.5 items-center gap-2 text-sm text-accent-text rounded-ui-sm cursor-pointer aria-selected:bg-hover",
          )}
          id={optionId(matches.length)}
          role="option"
          aria-selected={active === matches.length}
          onmousedown={(event) => {
            event.preventDefault();
          }}
          onmousemove={() => {
            moved = matches.length;
          }}
          onclick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            choose(matches.length);
            if (document.activeElement !== input) {
              suppressFocusOpen = true;
              input?.focus();
            }
          }}
        >
          <span {...style("icon-lucide--plus")} aria-hidden="true"></span>
          <span {...style("truncate")}>
            <Trans>
              Create <strong>{query.trim()}</strong>
            </Trans>
          </span>
        </li>
      {/if}
    </ul>
  {:else if note}
    <p
      {@attach popover}
      {...style(
        field.positionAnchor(),
        "fixed inset-auto mx-0 my-1 w-[anchor-size(width)] px-3.5 py-2.5 text-sm text-muted bg-raised rounded-ui-md border border-line shadow-soft",
        "[position-area:block-end_span-inline-end] [position-try-fallbacks:flip-block]",
      )}
      popover="manual"
      role="status"
    >
      {lookup === "failed" ? $t`Could not load this list.` : $t`Loading…`}
    </p>
  {/if}
</div>
