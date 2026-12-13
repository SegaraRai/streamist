<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import ModalDialog from "./ModalDialog.svelte";

  let {
    element = $bindable(),
    labelledby,
    title,
    confirmLabel,
    onconfirm,
    children,
  }: {
    element?: HTMLDialogElement;
    labelledby: string;
    title: string;
    confirmLabel?: string;
    onconfirm: () => void | Promise<void>;
    children: Snippet;
  } = $props();

  let pending = $state(false);

  async function confirmAction() {
    pending = true;
    try {
      await onconfirm();
      element?.close();
    } finally {
      pending = false;
    }
  }
</script>

<ModalDialog bind:element {labelledby} wide>
  <form
    {...style("modal-form")}
    onsubmit={(event) => {
      event.preventDefault();
      void confirmAction();
    }}
  >
    <h2 {...style("select-text")} id={labelledby}>
      {title}
    </h2>
    {@render children()}
    <div {...style("modal-actions")}>
      <button
        {...style("button-secondary")}
        type="button"
        disabled={pending}
        onclick={() => element?.close()}
      >
        {$t`Cancel`}
      </button>
      <button {...style("button-danger")} type="submit" disabled={pending} aria-busy={pending}>
        {confirmLabel ?? $t`Delete`}
      </button>
    </div>
  </form>
</ModalDialog>
