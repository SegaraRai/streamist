<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import ModalDialog from "./ModalDialog.svelte";

  let {
    element = $bindable(),
    labelledby,
    title,
    message,
    confirmLabel,
    danger = false,
    onconfirm,
  }: {
    element?: HTMLDialogElement;
    labelledby: string;
    title: string;
    message: string | Snippet;
    confirmLabel: string;
    danger?: boolean;
    onconfirm: () => void | Promise<void>;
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

<ModalDialog bind:element {labelledby}>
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
    <p {...style("text-muted leading-relaxed select-text")}>
      {#if typeof message === "string"}
        {message}
      {:else}
        {@render message()}
      {/if}
    </p>
    <div {...style("modal-actions")}>
      <button
        {...style("button-secondary")}
        type="button"
        disabled={pending}
        onclick={() => element?.close()}
      >
        {$t`Cancel`}
      </button>
      <button
        {...style("button-primary data-[danger=true]:text-white data-[danger=true]:bg-danger")}
        type="submit"
        disabled={pending}
        aria-busy={pending}
        data-danger={danger}
      >
        {confirmLabel}
      </button>
    </div>
  </form>
</ModalDialog>
