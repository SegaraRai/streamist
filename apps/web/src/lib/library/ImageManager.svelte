<script lang="ts">
  import { imageFileAccept, imageLimit } from "@streamist/core";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { errorMessage, type UiMessage } from "#lib/i18n.ts";
  import { getAppData } from "#lib/library/app-data.remote.ts";
  import { resolveMediaUrl } from "#lib/offline/media-url.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { uploadProgressMessage } from "#lib/upload/upload.ts";

  const app = useApp();
  const client = app.client;

  let {
    owner,
    title,
    backHref,
    initialImages,
  }: {
    owner: { type: "album" | "artist" | "playlist"; id: string };
    title: string;
    backHref: string;
    initialImages: ReturnType<typeof app.library.collectionImages>;
  } = $props();

  const images = $derived(
    app.library.status === "ready" ? app.library.collectionImages(owner) : initialImages,
  );
  const full = $derived(images.length >= imageLimit(owner.type));
  let uploadInput = $state<HTMLInputElement>();
  let deleteDialog = $state<HTMLDialogElement>();
  let pendingDeleteId = $state<string | null>(null);
  let status = $state<UiMessage | null>(null);
  let uploading = $state(false);

  /** Adds the chosen files one after another, as many as the item still has room for. */
  async function upload(files: readonly File[]) {
    const room = Math.max(0, imageLimit(owner.type) - images.length);
    const accepted = files.slice(0, room);
    uploading = true;
    try {
      for (const [index, file] of accepted.entries()) {
        status =
          accepted.length > 1
            ? msg`Preparing image ${String(index + 1)} of ${String(accepted.length)}…`
            : msg`Preparing image…`;
        await app.library.uploadCollectionImage(owner, file, null, (progress) => {
          status = uploadProgressMessage(progress);
        });
      }
      await getAppData().refresh();
      status =
        accepted.length < files.length
          ? msg`Added ${String(accepted.length)} images; the rest would go past the limit.`
          : accepted.length > 1
            ? msg`Added ${String(accepted.length)} images`
            : msg`Image added`;
    } catch (error) {
      status = errorMessage(error, msg`Image upload failed`);
    } finally {
      uploading = false;
      if (uploadInput) {
        uploadInput.value = "";
      }
    }
  }

  async function saveImage(imageId: string, quality: "original" | "encoded") {
    try {
      const { saved } = await app.library.saveMedia([imageId], quality);
      status = saved === 0 ? msg`This file is not available` : null;
    } catch (error) {
      status = errorMessage(error, msg`Could not save the file`);
    }
  }

  async function setRole(image: (typeof images)[number], value: "" | "artwork" | "heroBackground") {
    if (value === "") {
      if (image.role) {
        await app.library.replaceImageRole(owner, image.role, null);
        await getAppData().refresh();
      }
      return;
    }
    await app.library.replaceImageRole(owner, value, image.id);
    await getAppData().refresh();
  }

  async function confirmDelete() {
    if (!pendingDeleteId) {
      return;
    }
    await app.library.deleteImage(pendingDeleteId);
    await getAppData().refresh();
    pendingDeleteId = null;
  }

  async function rename(image: (typeof images)[number], name: string) {
    await app.library.renameImage(image.id, name);
    await getAppData().refresh();
  }
</script>

<svelte:head><title>{$t`Images`} · {title} · Streamist</title></svelte:head>

<div {...style("mx-auto w-full max-w-page px-page-gutter py-12 max-sm:px-4")}>
  <header {...style("flex mb-8 flex-wrap items-end justify-between gap-4")}>
    <div {...style("min-w-0")}>
      <a {...style("inline-flex mb-3 items-center gap-1.5")} href={client.href(backHref)}>
        <span {...style("icon-lucide--arrow-left")}></span>
        {$t`Back`}
      </a>
      <p {...style("mb-1 text-muted text-sm")}>
        {title}
      </p>
      <h1 {...style("text-4xl font-semibold tracking-tight")}>
        {$t`Images`}
      </h1>
    </div>
    <button
      {...style("button-primary")}
      type="button"
      disabled={!app.mediaTransformAvailable || full || uploading}
      onclick={() => {
        uploadInput?.click();
      }}
    >
      <span {...style("icon-lucide--upload")}></span>
      {$t`Add image`}
    </button>
    {#if full}
      <p {...style("text-muted text-sm")}>
        {$t`This item has as many images as it can hold (${app.formatCount(imageLimit(owner.type))}).`}
      </p>
    {/if}
    <input
      bind:this={uploadInput}
      {...style("sr-only")}
      type="file"
      accept={imageFileAccept}
      multiple
      disabled={!app.mediaTransformAvailable || full || uploading}
      onchange={(event) => {
        const files = [...(event.currentTarget.files ?? [])];
        if (files.length > 0) {
          void upload(files);
        }
      }}
    />
  </header>

  {#if status}
    <p {...style("mb-5 text-muted")} aria-live="polite">
      {typeof status === "string" ? status : $t(status)}
    </p>
  {/if}

  {#if images.length}
    <ul {...style("grid gap-4")}>
      {#each images as image (image.id)}
        <li
          {...style(
            "grid p-4 grid-cols-[8rem_minmax(0,1fr)] gap-5 bg-raised rounded-ui-lg border border-line max-sm:grid-cols-1",
          )}
        >
          <img
            {...style(
              "object-cover aspect-square size-32 rounded-artwork select-none max-sm:size-full",
            )}
            src={resolveMediaUrl(image.preview.src, "image")}
            srcset={image.preview.sources
              .map((source) => `${resolveMediaUrl(source.src, "image")} ${source.width}w`)
              .join(", ")}
            sizes="(max-width: 640px) calc(100vw - 4rem), 8rem"
            loading="lazy"
            decoding="async"
            width={image.preview.width}
            height={image.preview.height}
            alt=""
            ondragstart={(event) => {
              event.preventDefault();
            }}
          />
          <div {...style("grid min-w-0 content-start gap-4")}>
            <label {...style("grid gap-1.5 font-medium")}>
              {$t`Name`}
              <input
                value={image.name}
                maxlength="512"
                onblur={(event) => {
                  const name = event.currentTarget.value.trim();
                  if (name && name !== image.name) {
                    void rename(image, name);
                  } else {
                    event.currentTarget.value = image.name;
                  }
                }}
              />
            </label>
            <label {...style("grid gap-1.5 font-medium")}>
              {$t`Role`}
              <select
                value={image.role ?? ""}
                onchange={(event) => {
                  void setRole(
                    image,
                    event.currentTarget.value as "" | "artwork" | "heroBackground",
                  );
                }}
              >
                <option value="">{$t`No role`}</option>
                <option value="artwork">{$t`Artwork`}</option>
                {#if owner.type === "artist"}
                  <option value="heroBackground">{$t`Header background`}</option>
                {/if}
              </select>
            </label>
            <div {...style("flex flex-wrap items-center justify-between gap-3 text-muted text-xs")}>
              <span>
                {image.width} × {image.height}
              </span>
              <span {...style("flex flex-wrap gap-2")}>
                <button
                  {...style("button-secondary")}
                  type="button"
                  disabled={!image.downloadPath}
                  onclick={() => {
                    void saveImage(image.id, "original");
                  }}
                >
                  <span {...style("icon-lucide--download")}></span>
                  {$t`Original`}
                </button>
                <button
                  {...style("button-secondary")}
                  type="button"
                  onclick={() => {
                    void saveImage(image.id, "encoded");
                  }}
                >
                  <span {...style("icon-lucide--file-down")}></span>
                  {$t`Encoded`}
                </button>
              </span>
              <button
                {...style("button-danger")}
                type="button"
                onclick={() => {
                  pendingDeleteId = image.id;
                  deleteDialog?.showModal();
                }}
              >
                <span {...style("icon-lucide--trash-2")}></span>
                {$t`Delete`}
              </button>
            </div>
          </div>
        </li>
      {/each}
    </ul>
  {:else}
    <div
      {...style(
        "grid min-h-56 place-content-center gap-2 text-center text-muted rounded-ui-lg border border-line border-dashed",
      )}
    >
      <span {...style("icon-lucide--images mx-auto text-3xl")}></span>
      <p>
        {$t`No images yet`}
      </p>
    </div>
  {/if}
</div>

<ConfirmDialog
  bind:element={deleteDialog}
  labelledby="delete-image-title"
  title={$t`Delete image?`}
  message={$t`This image and its generated variants will be deleted.`}
  confirmLabel={$t`Delete`}
  danger
  onconfirm={confirmDelete}
/>
