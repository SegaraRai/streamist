<script lang="ts">
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import { Task } from "#lib/loading/task.svelte.ts";

  import ModalDialog from "./ModalDialog.svelte";
  import ModalHeader from "./ModalHeader.svelte";

  let {
    element = $bindable(),
    labelledby,
    title,
    message,
    confirmLabel,
    cancelLabel,
    danger = false,
    onconfirm,
  }: {
    element?: HTMLDialogElement | undefined;
    labelledby: string;
    title: string;
    message: string | Snippet;
    confirmLabel: string;
    /** Names what happens without confirming, where "Cancel" would be ambiguous. */
    cancelLabel?: string;
    danger?: boolean;
    onconfirm: () => void | Promise<void>;
  } = $props();

  const task = new Task();

  // Clear any previous error message when the dialog closes.
  $effect(() => {
    const dialog = element;
    const clear = () => {
      task.error = null;
    };
    dialog?.addEventListener("close", clear);
    return () => {
      dialog?.removeEventListener("close", clear);
    };
  });

  async function confirmAction() {
    if (await task.run(onconfirm, msg`Could not complete this action.`)) {
      element?.close();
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
    {#if task.error}
      <p role="alert" {...style("text-sm text-danger")}>
        {typeof task.error === "string" ? task.error : $t(task.error)}
      </p>
    {/if}
    <div {...style("modal-actions")}>
      <!-- svelte-ignore a11y_autofocus -- the dialog starts on the choice that changes nothing -->
      <button
        {...style("button-secondary")}
        type="button"
        autofocus
        disabled={task.running}
        onclick={() => element?.close()}
      >
        {cancelLabel ?? $t`Cancel`}
      </button>
      <button
        {...style("button-primary data-[danger=true]:text-white data-[danger=true]:bg-danger")}
        type="submit"
        disabled={task.running}
        aria-busy={task.running}
        data-danger={danger}
      >
        {confirmLabel}
      </button>
    </div>
  </form>
</ModalDialog>
