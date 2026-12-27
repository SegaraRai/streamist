<script lang="ts">
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import { errorMessage, type UiMessage } from "#lib/i18n.ts";

  import ModalDialog from "./ModalDialog.svelte";
  import ModalHeader from "./ModalHeader.svelte";

  let {
    element = $bindable(),
    labelledby,
    title,
    message,
    confirmLabel,
    danger = false,
    onconfirm,
  }: {
    element?: HTMLDialogElement | undefined;
    labelledby: string;
    title: string;
    message: string | Snippet;
    confirmLabel: string;
    danger?: boolean;
    onconfirm: () => void | Promise<void>;
  } = $props();

  let pending = $state(false);
  let error = $state<UiMessage>();

  // Clear any previous error message when the dialog closes.
  $effect(() => {
    const dialog = element;
    const clear = () => {
      error = undefined;
    };
    dialog?.addEventListener("close", clear);
    return () => {
      dialog?.removeEventListener("close", clear);
    };
  });

  async function confirmAction() {
    pending = true;
    error = undefined;
    try {
      await onconfirm();
      element?.close();
    } catch (reason) {
      error = errorMessage(reason, msg`Could not complete this action.`);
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
    <ModalHeader id={labelledby}>
      {title}
    </ModalHeader>
    <p {...style("text-muted leading-relaxed")}>
      {#if typeof message === "string"}
        {message}
      {:else}
        {@render message()}
      {/if}
    </p>
    {#if error}
      <p role="alert" {...style("text-sm text-danger")}>
        {typeof error === "string" ? error : $t(error)}
      </p>
    {/if}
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
