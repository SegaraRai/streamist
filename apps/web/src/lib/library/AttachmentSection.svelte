<script lang="ts">
  import type { PublicAttachment } from "@streamist/core/library";
  import { TRASH_RETENTION_DAYS } from "@streamist/core/maintenance";
  import { TEXT_MAX_LENGTH } from "@streamist/core/text";
  import { Trans, msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { tick } from "svelte";

  import { formatBytes } from "#lib/format.ts";
  import { errorMessage, type UiMessage } from "#lib/i18n.ts";
  import { collectionOptions } from "#lib/library/collection-options.svelte.ts";
  import EmptyFiles from "#lib/library/EmptyFiles.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import ActionMenu from "#lib/ui/ActionMenu.svelte";
  import Combobox from "#lib/ui/Combobox.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { actionMenuOnContextMenu } from "#lib/ui/context-menu.ts";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";
  import ModalHeader from "#lib/ui/ModalHeader.svelte";
  import { withUploads } from "#lib/upload/added-items.ts";
  import UploadingFile from "#lib/upload/UploadingFile.svelte";

  const app = useApp();

  let {
    albumId,
    hidden = false,
  }: {
    albumId: string;
    /** Hides the attachment list while keeping dialogs mounted so an active delete/move dialog can still close cleanly. */
    hidden?: boolean;
  } = $props();

  const attachments = $derived(app.library.albumAttachments(albumId));
  const items = $derived(
    withUploads(
      attachments,
      app.files.of(
        {
          type: "album",
          id: albumId,
        },
        "attachment",
      ),
      (upload) => app.files.result(upload),
    ),
  );

  let section = $state<HTMLElement>();
  let renameDialog = $state<HTMLDialogElement>();
  let moveDialog = $state<HTMLDialogElement>();
  let deleteDialog = $state<HTMLDialogElement>();
  // Target attachment for the active dialog; retained after closing so dialog text does not flicker.
  let chosen = $state.raw<PublicAttachment>();
  let name = $state("");
  let targetId = $state("");
  let status = $state<UiMessage | null>(null);
  let failed = $state(false);

  const targets = collectionOptions(app.library, {
    kind: () => "album",
    exclude: () => albumId,
    offer: () => app.library.collectionTargets("album", albumId),
  });

  function report(message: UiMessage | null, failure = false) {
    status = message;
    failed = failure;
  }

  /** Scrolls the attachment section into view after adding files, in case the image list pushes it below the fold. */
  export async function reveal() {
    await tick();
    section?.scrollIntoView({
      block: "nearest",
    });
  }

  async function download(attachment: PublicAttachment) {
    try {
      const { saved } = await app.library.saveMedia([attachment.id], "original");
      report(saved === 0 ? msg`This file is not available` : null, saved === 0);
    } catch (error) {
      report(errorMessage(error, msg`Could not download the file`), true);
    }
  }

  function details({ name: filename, sourceFile }: PublicAttachment) {
    const extension = /.\.([^.\s]{1,8})$/u.exec(filename)?.[1]?.toUpperCase();
    return [extension, sourceFile && formatBytes(sourceFile.byteSize, app.user?.locale)]
      .filter(Boolean)
      .join(" · ");
  }

  function fileType({ sourceFile }: PublicAttachment) {
    const mediaType = sourceFile?.mediaType ?? "";
    return mediaType === "application/pdf"
      ? "pdf"
      : mediaType.startsWith("text/")
        ? "text"
        : "other";
  }

  async function rename() {
    if (chosen && name.trim() !== chosen.name) {
      await app.library.renameAttachment(chosen.id, name);
    }
    renameDialog?.close();
  }

  async function move() {
    if (!chosen || !targetId) {
      return;
    }
    await app.library.moveAttachment(chosen.id, targetId);
    moveDialog?.close();
  }

  async function remove() {
    if (chosen) {
      await app.library.deleteAttachment(chosen.id);
    }
  }
</script>

{#if !hidden}
  <section
    bind:this={section}
    {...style("mt-10 scroll-mt-24 scroll-mb-6")}
    id="attachments"
    aria-labelledby={`attachments-${albumId}`}
  >
    <!-- Match the height of the Images section heading, which includes action buttons. -->
    <header {...style("min-h-9 section-heading-row")}>
      <h2 id={`attachments-${albumId}`}>
        {$t`Attachments`}
      </h2>
    </header>
    {#if items.length}
      <ul {...style("item-list")}>
        {#each items as entry (entry.key)}
          {#if entry.upload}
            <li {...style("item-row")}>
              <UploadingFile upload={entry.upload} layout="file" />
            </li>
          {:else}
            {const attachment = $derived(entry.item)}
            <li {@attach actionMenuOnContextMenu} {...style("item-row press-row")}>
              <span {...style("item-row-icon")}>
                <span
                  {...style(
                    {
                      pdf: "icon-lucide--book-open",
                      text: "icon-lucide--file-text",
                      other: "icon-lucide--file",
                    }[fileType(attachment)],
                  )}
                ></span>
              </span>
              <div {...style("select-text item-row-content")}>
                <strong {...style("block truncate font-medium")} title={attachment.name}>
                  {attachment.name}
                </strong>
                <small {...style("text-muted")}>
                  {details(attachment)}
                </small>
              </div>
              <ActionMenu
                id={`attachment-actions-${attachment.id}`}
                label={$t`Actions for ${attachment.name}`}
              >
                {#snippet trigger()}
                  <span {...style("icon-lucide--ellipsis text-lg")}></span>
                {/snippet}
                <button
                  {...style("action-menu-item")}
                  type="button"
                  disabled={!attachment.sourceFile?.downloadPath}
                  onclick={() => {
                    void download(attachment);
                  }}
                >
                  <span {...style("icon-lucide--download")}></span>
                  {$t`Download`}
                </button>
                {#if app.canEditLibrary}
                  <div {...style("action-menu-divider")} role="separator"></div>
                  <button
                    {...style("action-menu-item")}
                    type="button"
                    onclick={() => {
                      chosen = attachment;
                      name = attachment.name;
                      renameDialog?.showModal();
                    }}
                  >
                    <span {...style("icon-lucide--pencil")}></span>
                    {$t`Rename`}
                  </button>
                  <button
                    {...style("action-menu-item")}
                    type="button"
                    disabled={!targets.search && !targets.options.length}
                    onclick={() => {
                      chosen = attachment;
                      targetId = "";
                      moveDialog?.showModal();
                    }}
                  >
                    <span {...style("icon-lucide--folder-input")}></span>
                    {$t`Move to another album`}
                  </button>
                  <div {...style("action-menu-divider")} role="separator"></div>
                  <button
                    {...style("text-danger action-menu-item")}
                    type="button"
                    onclick={() => {
                      chosen = attachment;
                      deleteDialog?.showModal();
                    }}
                  >
                    <span {...style("icon-lucide--trash-2")}></span>
                    {$t`Delete`}
                  </button>
                {/if}
              </ActionMenu>
            </li>
          {/if}
        {/each}
      </ul>
    {:else}
      <EmptyFiles kind="attachment" label={$t`No attachments yet`} />
    {/if}
    {#if status}
      <p
        {...style("mt-3 text-sm", failed ? "text-danger" : "text-muted")}
        role={failed ? "alert" : "status"}
      >
        {typeof status === "string" ? status : $t(status)}
      </p>
    {/if}
  </section>
{/if}

<ModalDialog
  bind:element={renameDialog}
  labelledby={`rename-attachment-${albumId}`}
  dismissible={false}
>
  <form
    {...style("modal-form")}
    onsubmit={(event) => {
      event.preventDefault();
      void rename();
    }}
  >
    <ModalHeader id={`rename-attachment-${albumId}`}>
      {$t`Rename attachment`}
    </ModalHeader>
    <label {...style("form-field")}>
      {$t`Name`}
      <input {...style("form-control")} required maxlength={TEXT_MAX_LENGTH} bind:value={name} />
    </label>
    <div {...style("modal-actions")}>
      <button {...style("button-secondary")} type="button" onclick={() => renameDialog?.close()}>
        {$t`Cancel`}
      </button>
      <button {...style("button-primary")} type="submit" disabled={!name.trim()}>
        {$t`Save`}
      </button>
    </div>
  </form>
</ModalDialog>

<ModalDialog bind:element={moveDialog} labelledby={`move-attachment-${albumId}`}>
  <form
    {...style("modal-form")}
    onsubmit={(event) => {
      event.preventDefault();
      void move();
    }}
  >
    <ModalHeader id={`move-attachment-${albumId}`}>
      {$t`Move to another album`}
    </ModalHeader>
    <p {...style("text-muted wrap-break-word")}>
      {chosen?.name}
    </p>
    <label {...style("form-field")}>
      {$t`Album`}
      <Combobox
        id={`move-attachment-${albumId}-target`}
        label={$t`Album`}
        placeholder={$t`Search albums`}
        required
        options={targets.options}
        search={targets.search}
        selected={targetId || null}
        onselect={(option) => {
          targetId = option.id;
        }}
      />
    </label>
    <div {...style("modal-actions")}>
      <button {...style("button-secondary")} type="button" onclick={() => moveDialog?.close()}>
        {$t`Cancel`}
      </button>
      <button {...style("button-primary")} type="submit" disabled={!targetId}>
        {$t`Move`}
      </button>
    </div>
  </form>
</ModalDialog>

<ConfirmDialog
  bind:element={deleteDialog}
  labelledby={`delete-attachment-${albumId}`}
  title={$t`Delete attachment?`}
  confirmLabel={$t`Delete`}
  danger
  onconfirm={remove}
>
  {#snippet message()}
    <Trans>
      “<strong>{chosen?.name}</strong>” will be moved to the trash, where you can restore it for
      {TRASH_RETENTION_DAYS}
      days.
    </Trans>
  {/snippet}
</ConfirmDialog>
