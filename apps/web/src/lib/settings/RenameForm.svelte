<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  let {
    value,
    label,
    maxlength,
    placeholder,
    required = true,
    onsave,
    oncancel,
  }: {
    value: string;
    label: string;
    maxlength: number;
    placeholder?: string;
    required?: boolean;
    /** Invoked with the trimmed input value on submit. */
    onsave: (name: string) => void | Promise<void>;
    oncancel: () => void;
  } = $props();

  let draft = $state(untrack(() => value));
  let saving = $state(false);

  function focus(node: HTMLInputElement) {
    node.focus();
    node.select();
  }
</script>

<form
  {...style("flex min-w-0 flex-1 items-center gap-2")}
  onsubmit={async (event) => {
    event.preventDefault();
    const name = draft.trim();
    if (name === value || (required && !name)) {
      oncancel();
      return;
    }
    saving = true;
    try {
      await onsave(name);
    } finally {
      saving = false;
    }
  }}
>
  <input
    {@attach focus}
    {...style("flex-1 form-control")}
    {maxlength}
    {placeholder}
    {required}
    aria-label={label}
    bind:value={draft}
    onkeydown={(event) => {
      if (event.key === "Escape") {
        oncancel();
      }
    }}
  />
  <button {...style("button-icon")} type="submit" aria-label={$t`Save`} disabled={saving}>
    <span {...style("icon-lucide--check")}></span>
  </button>
  <button {...style("button-icon")} type="button" aria-label={$t`Cancel`} onclick={oncancel}>
    <span {...style("icon-lucide--x")}></span>
  </button>
</form>
