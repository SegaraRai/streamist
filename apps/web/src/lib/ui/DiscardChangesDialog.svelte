<script lang="ts">
  import { t } from "lingui-for-svelte/macro";

  import ConfirmDialog from "./ConfirmDialog.svelte";
  import type { UnsavedChanges } from "./edit-draft.svelte.ts";

  let {
    unsaved,
  }: {
    unsaved: UnsavedChanges;
  } = $props();

  let element = $state<HTMLDialogElement>();

  $effect(() => {
    if (unsaved.asked && element && !element.open) {
      element.showModal();
    }
  });

  $effect(() => {
    const dialog = element;
    const closed = () => {
      unsaved.asked = null;
    };
    dialog?.addEventListener("close", closed);
    return () => {
      dialog?.removeEventListener("close", closed);
    };
  });

  /**
   * Handles Escape for the question and the form below it, wherever the focus is. Left to the
   * browser, Escape pressed repeatedly closes the form: a page may refuse only one close request
   * until the user does something else, and a dialog that opened without such an action closes
   * together with the one below it.
   */
  function escape(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) {
      return;
    }
    if (element?.open) {
      event.preventDefault();
      element.close();
    } else if (
      unsaved.draft &&
      // Another dialog or a menu above the form closes first.
      document.querySelectorAll("dialog:modal").length === 1 &&
      !document.querySelector('[popover="auto"]:popover-open')
    ) {
      event.preventDefault();
      unsaved.draft.leave();
    }
  }
</script>

<svelte:document onkeydown={escape} />

<ConfirmDialog
  bind:element
  labelledby="discard-changes-title"
  title={$t`Discard your changes?`}
  message={$t`What you changed has not been saved.`}
  confirmLabel={$t`Discard`}
  cancelLabel={$t`Keep editing`}
  danger
  onconfirm={() => {
    unsaved.asked?.();
  }}
/>
