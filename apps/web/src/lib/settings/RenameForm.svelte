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
    /** Gets the trimmed name. */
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
  {...style("flex min-w-0 flex-1 flex-wrap gap-2")}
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
    use:focus
    {...style("w-auto min-w-40 flex-1 form-control")}
    aria-label={label}
    {maxlength}
    {placeholder}
    {required}
    bind:value={draft}
    onkeydown={(event) => {
      if (event.key === "Escape") {
        oncancel();
      }
    }}
  />
  <button {...style("button-primary button-fit")} type="submit" disabled={saving}>
    {$t`Save`}
  </button>
  <button {...style("button-secondary button-fit")} type="button" onclick={oncancel}>
    {$t`Cancel`}
  </button>
</form>
