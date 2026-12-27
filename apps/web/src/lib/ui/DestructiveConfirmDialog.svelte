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
    confirmLabel,
    onconfirm,
    children,
  }: {
    element?: HTMLDialogElement | undefined;
    labelledby: string;
    title: string;
    confirmLabel?: string;
    onconfirm: () => void | Promise<void>;
    children: Snippet;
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

<ModalDialog bind:element {labelledby} wide>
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
    {@render children()}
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
      <button {...style("button-danger")} type="submit" disabled={pending} aria-busy={pending}>
        {confirmLabel ?? $t`Delete`}
      </button>
    </div>
  </form>
</ModalDialog>
