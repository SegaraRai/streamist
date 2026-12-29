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
    {#if task.error}
      <p role="alert" {...style("text-sm text-danger")}>
        {typeof task.error === "string" ? task.error : $t(task.error)}
      </p>
    {/if}
    <div {...style("modal-actions")}>
      <button
        {...style("button-secondary")}
        type="button"
        disabled={task.running}
        onclick={() => element?.close()}
      >
        {$t`Cancel`}
      </button>
      <button
        {...style("button-danger")}
        type="submit"
        disabled={task.running}
        aria-busy={task.running}
      >
        {confirmLabel ?? $t`Delete`}
      </button>
    </div>
  </form>
</ModalDialog>
