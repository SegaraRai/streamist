<script lang="ts" module>
  export interface ComboboxOption {
    id: string;
    label: string;
    /** A second line, such as an album's artist. */
    detail?: string;
  }
</script>

<script lang="ts">
  import { Trans } from "lingui-for-svelte/macro";
  import { style, type StyleProps } from "stillwind/svelte";

  import { scrollbar } from "./scrollbar.ts";

  const LIMIT = 50;

  let {
    id,
    label,
    options,
    selected,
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
    /** The field's accessible name. */
    label: string;
    options: readonly ComboboxOption[];
    /**
     * The chosen option, shown in the field while it is not being typed in. Leave it out for a
     * field that only adds, such as tags, which clears after each choice.
     */
    selected?: string | null;
    /** Options already taken, which are not offered. */
    exclude?: ReadonlySet<string>;
    placeholder?: string;
    maxlength?: number;
    required?: boolean;
    disabled?: boolean;
    /** What is typed. */
    query?: string;
    onselect: (option: ComboboxOption) => void;
    /** Offers to create what is typed when no option has that name. */
    oncreate?: (label: string) => void;
  } = $props();

  /** Lays the options over everything, a dialog's edges included, below the field. */
  function popover(node: HTMLElement) {
    node.showPopover();
  }

  const normalized = (text: string) => text.trim().toLocaleLowerCase();
  const optionId = (index: number) => `${id}-option-${String(index)}`;

  let suppressFocusOpen = false;

  let input = $state<HTMLInputElement>();
  let open = $state(false);
  let typing = $state(false);
  /** The option the arrow keys are on, by index into the shown rows. */
  let active = $state(0);

  const selectedOption = $derived(options.find((option) => option.id === selected) ?? null);

  /** Options matching what is typed, those that start with it first; all of them before typing. */
  const matches = $derived.by(() => {
    const typed = typing ? normalized(query) : "";
    const offered = options.filter((option) => !exclude?.has(option.id));
    if (!typed) {
      return offered.slice(0, LIMIT);
    }
    return offered
      .filter((option) => normalized(option.label).includes(typed))
      .toSorted(
        (left, right) =>
          Number(!normalized(left.label).startsWith(typed)) -
            Number(!normalized(right.label).startsWith(typed)) ||
          left.label.localeCompare(right.label),
      )
      .slice(0, LIMIT);
  });
  /** What is typed can be created when nothing has exactly that name. */
  const creatable = $derived(
    Boolean(oncreate) &&
      typing &&
      Boolean(query.trim()) &&
      !options.some((option) => normalized(option.label) === normalized(query)),
  );
  const rows = $derived(matches.length + (creatable ? 1 : 0));
  const expanded = $derived(open && rows > 0);
  const listId = $derived(`${id}-options`);

  // Away from the field, it shows the chosen option.
  $effect(() => {
    if (!typing && selected !== undefined) {
      query = selectedOption?.label ?? "";
    }
  });

  function choose(index: number) {
    const option = matches[index];
    if (option) {
      onselect(option);
    } else if (creatable && index === matches.length) {
      oncreate?.(query.trim());
    } else {
      return;
    }
    typing = false;
    open = false;
    active = 0;
    if (selected === undefined) {
      query = "";
    }
  }

  function move(step: number) {
    open = true;
    active = rows ? (active + step + rows) % rows : 0;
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
      typing = true;
      open = true;
      active = 0;
    }}
    onfocus={() => {
      if (suppressFocusOpen) {
        suppressFocusOpen = false;
        return;
      }
      open = true;
    }}
    onclick={() => {
      open = true;
    }}
    onblur={() => {
      open = false;
      typing = false;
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
          if (expanded) {
            // Closes the options, not the dialog around the field.
            event.preventDefault();
            event.stopPropagation();
            open = false;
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
        <!-- Chosen with the pointer before the field loses the focus. -->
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
            active = index;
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
            active = matches.length;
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
  {/if}
</div>
