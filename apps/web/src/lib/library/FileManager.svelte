<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolveMediaUrl } from "@streamist/client/media";
  import { artworkSrcset, pickArtworkSource, type PublicImage } from "@streamist/core/library";
  import { imageLimit } from "@streamist/core/limits";
  import { TRASH_RETENTION_DAYS } from "@streamist/core/maintenance";
  import { imageFileAccept } from "@streamist/core/media";
  import { TEXT_MAX_LENGTH } from "@streamist/core/text";
  import { msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount, untrack } from "svelte";

  import { seedFixtureFileUploads } from "#fixtures/upload";
  import { errorMessage, type UiMessage } from "#lib/i18n.ts";
  import ImageViewer from "#lib/images/ImageViewer.svelte";
  import AttachmentSection from "#lib/library/AttachmentSection.svelte";
  import EmptyFiles from "#lib/library/EmptyFiles.svelte";
  import { sortImages } from "#lib/library/image-order.ts";
  import { formatSourceImageInfo } from "#lib/library/source-info.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import ActionMenu from "#lib/ui/ActionMenu.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { actionMenuOnContextMenu } from "#lib/ui/context-menu.ts";
  import { withUploads } from "#lib/upload/added-items.ts";
  import FileDropTarget from "#lib/upload/FileDropTarget.svelte";
  import UploadingFile from "#lib/upload/UploadingFile.svelte";

  type Role = PublicImage["role"];
  type StringRole = Exclude<Role, null> | "";

  const app = useApp();
  const client = app.client;

  let {
    owner,
    title,
    backHref,
  }: {
    owner: {
      type: "album" | "artist" | "playlist";
      id: string;
    };
    title: string;
    backHref: string;
  } = $props();

  // Only albums support non-image attachments.
  const hasAttachments = $derived(owner.type === "album");
  const manages = $derived(app.canManageLibrary);

  const roleOptions = $derived([
    {
      label: $t`No role`,
      role: "",
    },
    {
      label: $t`Artwork`,
      role: "artwork" as const,
    },
    ...(owner.type === "artist"
      ? [
          {
            label: $t`Header background`,
            role: "heroBackground" as const,
          },
        ]
      : []),
  ]) satisfies {
    label: string;
    role: StringRole;
  }[];

  // Managed profiles have read-only access: allow viewing album attachments, but redirect away from
  // image-management pages for other collection types.
  $effect(() => {
    if (!manages && !hasAttachments) {
      void goto(backHref, {
        replace: true,
      });
    }
  });

  // Snapshot each image's initial name on page load so renaming an image does not reorder it in place
  // while the user is editing.
  const sortNames = new Map<string, string>();

  const sorted = $derived.by(() => {
    const current = app.library.collectionImages(owner);
    for (const image of current) {
      if (!sortNames.has(image.id)) {
        sortNames.set(image.id, image.name);
      }
    }
    return sortImages(current, (image) => sortNames.get(image.id) ?? image.name);
  });
  const items = $derived(
    withUploads(sorted, app.files.of(owner, "image"), (upload) => app.files.result(upload)),
  );
  /** Ordered list of stored images matching the display order used by ImageViewer. */
  const images = $derived(items.flatMap(({ item }) => item ?? []));

  onMount(() => {
    seedFixtureFileUploads(owner, (uploads) => {
      app.files.entries = uploads;
    });
  });

  // Keep newly added uploads pinned at the top until navigating away from this page.
  $effect(() => {
    const current = owner;
    untrack(() => {
      app.files.settle(current);
    });
    return () => {
      app.files.settle(current);
    };
  });

  const underway = $derived(app.files.of(owner));
  const failedCount = $derived(underway.filter((upload) => upload.status === "failed").length);
  const activeCount = $derived(
    underway.filter((upload) => upload.status !== "failed" && upload.status !== "done").length,
  );
  const summary = $derived(
    [
      activeCount ? $plural(activeCount, { one: "Adding # file", other: "Adding # files" }) : null,
      failedCount ? $plural(failedCount, { one: "# failed", other: "# failed" }) : null,
    ]
      .filter(Boolean)
      .join(" · "),
  );
  const view = $derived(app.device.values.imageView);

  function setView(next: "grid" | "list") {
    app.device.set("imageView", next);
  }

  function roleLabel(role: Role) {
    return role === "artwork"
      ? $t`Artwork`
      : role === "heroBackground"
        ? $t`Header background`
        : null;
  }

  /** True when the collection has no images, attachments, or active uploads, hiding section headers. */
  const empty = $derived(
    !items.length &&
      !(
        hasAttachments &&
        (app.library.albumAttachments(owner.id).length ||
          app.files.of(owner, "attachment").some((upload) => upload.status !== "done"))
      ),
  );
  const emptyLabel = $derived(
    hasAttachments ? $t`No images or attachments yet` : $t`No images yet`,
  );

  const pageTitle = $derived(hasAttachments ? $t`Images and attachments` : $t`Images`);
  const full = $derived(images.length >= imageLimit(owner.type));
  let uploadInput = $state<HTMLInputElement>();
  let attachments = $state<AttachmentSection>();
  let deleteDialog = $state<HTMLDialogElement>();
  let pendingDeleteId = $state<string | null>(null);
  let status = $state<UiMessage | null>(null);
  // Album attachments do not require media transcoding or count against the image limit.
  const canAdd = $derived(hasAttachments || (app.mediaTransformAvailable && !full));
  let viewerIndex = $state(-1);

  /** Enqueues image files for the image gallery and non-image files as album attachments. */
  function addFiles(files: readonly File[]) {
    const { added, leftOut } = app.files.add(owner, files);
    status = leftOut
      ? msg`${plural(leftOut, {
          one: "# file was skipped because it exceeds the limit.",
          other: "# files were skipped because they exceed the limit.",
        })}`
      : null;
    if (added.length > 0 && added.every(({ kind }) => kind === "attachment")) {
      attachments?.reveal();
    }
  }

  async function saveImage(imageId: string, quality: "original" | "encoded") {
    try {
      const { saved } = await app.library.saveMedia([imageId], quality);
      status = saved === 0 ? msg`This file is not available` : null;
    } catch (error) {
      status = errorMessage(error, msg`Could not export the file`);
    }
  }

  async function setRole(image: PublicImage, value: StringRole) {
    if (value === "") {
      if (image.role) {
        await app.library.replaceImageRole(owner, image.role, null);
      }
      return;
    }
    await app.library.replaceImageRole(owner, value, image.id);
  }

  async function confirmDelete() {
    if (!pendingDeleteId) {
      return;
    }
    await app.library.deleteImage(pendingDeleteId);
    pendingDeleteId = null;
  }

  async function rename(image: PublicImage, name: string) {
    await app.library.renameImage(image.id, name);
  }
</script>

<svelte:head>
  <title>{pageTitle} · {title} · Streamist</title>
</svelte:head>

{#snippet preview(image: PublicImage, sizes: string)}
  {const resolvedSources = $derived(
    image.preview.sources.map((source) => ({
      ...source,
      src: resolveMediaUrl(source.src, "image"),
    })),
  )}
  {const fallback = $derived(pickArtworkSource(resolvedSources, 640))}
  <button
    {...style("block size-full cursor-zoom-in artwork-shape")}
    type="button"
    aria-label={$t`View ${image.name}`}
    data-tooltip=""
    data-kind={owner.type}
    onclick={() => {
      viewerIndex = images.indexOf(image);
    }}
  >
    <img
      {...style("object-cover aspect-square size-full bg-hover select-none artwork-shape")}
      src={fallback?.src}
      srcset={artworkSrcset(resolvedSources)}
      {sizes}
      loading="lazy"
      decoding="async"
      width={image.preview.width}
      height={image.preview.height}
      alt=""
      draggable="false"
    />
  </button>
{/snippet}

{#snippet nameField(image: PublicImage, compact: boolean)}
  {#if manages}
    <input
      {...style(
        "form-control",
        compact &&
          "min-h-8 px-2 py-1 text-sm font-semibold bg-transparent border-transparent hover:border-line focus:bg-raised focus:border-line",
      )}
      value={image.name}
      maxlength={TEXT_MAX_LENGTH}
      aria-label={$t`Name`}
      onkeydown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.currentTarget.value = image.name;
          event.currentTarget.blur();
        }
      }}
      onblur={(event) => {
        const name = event.currentTarget.value.trim();
        if (name && name !== image.name) {
          void rename(image, name);
        } else {
          event.currentTarget.value = image.name;
        }
      }}
    />
  {:else}
    <strong {...style("block truncate text-sm select-text", compact && "px-2")} title={image.name}>
      {image.name}
    </strong>
  {/if}
{/snippet}

{#snippet imageMenu(image: PublicImage, withRoles: boolean)}
  {#if manages || app.canExport}
    <ActionMenu id={`image-actions-${image.id}`} label={$t`Image actions`}>
      {#snippet trigger()}
        <span {...style("icon-lucide--ellipsis text-lg")}></span>
      {/snippet}
      <button
        {...style("action-menu-item")}
        type="button"
        onclick={() => {
          viewerIndex = images.indexOf(image);
        }}
      >
        <span {...style("icon-lucide--maximize-2")}></span>
        {$t`View`}
      </button>
      <div {...style("action-menu-divider")} role="separator"></div>
      {#if manages && withRoles}
        {#if image.role !== "artwork"}
          <button
            {...style("action-menu-item")}
            type="button"
            onclick={() => {
              void setRole(image, "artwork");
            }}
          >
            <span {...style("icon-lucide--image")}></span>
            {$t`Use as artwork`}
          </button>
        {/if}
        {#if owner.type === "artist" && image.role !== "heroBackground"}
          <button
            {...style("action-menu-item")}
            type="button"
            onclick={() => {
              void setRole(image, "heroBackground");
            }}
          >
            <span {...style("icon-lucide--image-up")}></span>
            {$t`Use as header background`}
          </button>
        {/if}
        {#if image.role}
          <button
            {...style("action-menu-item")}
            type="button"
            onclick={() => {
              void setRole(image, "");
            }}
          >
            <span {...style("icon-lucide--circle-off")}></span>
            {$t`Stop using`}
          </button>
        {/if}
        <div {...style("action-menu-divider")} role="separator"></div>
      {/if}
      {#if app.canExport}
        <button
          {...style("action-menu-item")}
          type="button"
          disabled={!image.downloadPath}
          onclick={() => {
            void saveImage(image.id, "original");
          }}
        >
          <span {...style("icon-lucide--download")}></span>
          {$t`Export original`}
        </button>
        <button
          {...style("action-menu-item")}
          type="button"
          onclick={() => {
            void saveImage(image.id, "encoded");
          }}
        >
          <span {...style("icon-lucide--file-down")}></span>
          {$t`Export encoded`}
        </button>
      {/if}
      {#if manages}
        <div {...style("action-menu-divider")} role="separator"></div>
        <button
          {...style("text-danger action-menu-item")}
          type="button"
          onclick={() => {
            pendingDeleteId = image.id;
            deleteDialog?.showModal();
          }}
        >
          <span {...style("icon-lucide--trash-2")}></span>
          {$t`Delete`}
        </button>
      {/if}
    </ActionMenu>
  {/if}
{/snippet}

{#snippet viewSwitch()}
  <div
    {...style("flex flex-none gap-1", hasAttachments ? "button-size-sm" : "button-size-md")}
    role="group"
    aria-label={$t`View`}
  >
    <button
      {...style("button-icon-toggle")}
      type="button"
      aria-label={$t`Grid`}
      aria-pressed={view === "grid"}
      onclick={() => {
        setView("grid");
      }}
    >
      <span {...style("icon-lucide--layout-grid")}></span>
    </button>
    <button
      {...style("button-icon-toggle")}
      type="button"
      aria-label={$t`List`}
      aria-pressed={view === "list"}
      onclick={() => {
        setView("list");
      }}
    >
      <span {...style("icon-lucide--list")}></span>
    </button>
  </div>
{/snippet}

{#if manages || hasAttachments}
  <div {...style("page-container")}>
    <a {...style("inline-flex mb-4 items-center gap-1.5 link-muted")} href={client.href(backHref)}>
      <span {...style("icon-lucide--arrow-left")}></span>
      {title}
    </a>
    <PageIntro
      title={pageTitle}
      eyebrow={title}
      description={
        summary
          ? summary
          : manages && full
            ? $t`This item has as many images as it can hold (${app.formatCount(imageLimit(owner.type))}).`
            : undefined
      }
    >
      {#snippet actions()}
        {#if !hasAttachments && items.length}
          {@render viewSwitch()}
        {/if}
        {#if manages}
          <button
            {...style("button-primary")}
            type="button"
            disabled={!canAdd}
            onclick={() => {
              uploadInput?.click();
            }}
          >
            <span {...style("icon-lucide--upload")}></span>
            {hasAttachments ? $t`Add files` : $t`Add image`}
          </button>
        {/if}
      {/snippet}
    </PageIntro>

    {#if manages}
      <FileDropTarget
        label={hasAttachments ? $t`Drop files to add them` : $t`Drop images to add them`}
        refusal={
          canAdd
            ? null
            : full
              ? $t`This item has as many images as it can hold (${app.formatCount(imageLimit(owner.type))}).`
              : $t`Images cannot be added right now`
        }
        onfiles={addFiles}
      />
    {/if}

    <input
      bind:this={uploadInput}
      {...style("sr-only")}
      type="file"
      accept={hasAttachments ? undefined : imageFileAccept}
      multiple
      disabled={!canAdd}
      tabindex="-1"
      aria-hidden="true"
      onchange={(event) => {
        const files = [...(event.currentTarget.files ?? [])];
        // Clear input value so the user can re-select the same file (e.g. after a failure).
        event.currentTarget.value = "";
        if (files.length > 0) {
          addFiles(files);
        }
      }}
    />

    {#if hasAttachments && !empty}
      <header {...style("mt-10 min-h-9 section-heading-row")}>
        <h2>
          {$t`Images`}
        </h2>
        {#if items.length}
          {@render viewSwitch()}
        {/if}
      </header>
    {/if}
    {#if status}
      <p {...style("mb-5 text-muted")} role="status">
        {typeof status === "string" ? status : $t(status)}
      </p>
    {/if}

    {#if items.length && view === "grid"}
      <ul
        {...style(
          "grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-4 gap-y-6 max-split:grid-cols-2 max-split:gap-3",
          // Add extra top margin in grid view so image edges align visually with list-view row padding.
          hasAttachments && "mt-8",
        )}
      >
        {#each items as entry (entry.key)}
          {#if entry.upload}
            <li {...style("grid min-w-0 content-start gap-2")} data-kind={owner.type}>
              <UploadingFile upload={entry.upload} layout="tile" />
            </li>
          {:else}
            {const image = $derived(entry.item)}
            <li
              {@attach actionMenuOnContextMenu}
              {...style("grid min-w-0 content-start gap-2 press-card")}
            >
              <div {...style("relative")}>
                {@render preview(image, `${style.media("max-split")} 50vw, 14rem`)}
                {#if image.role}
                  <span
                    {...style(
                      "absolute top-2 left-2 px-2 py-0.5 text-xs text-ink font-semibold bg-raised/90 rounded-full shadow-soft backdrop-blur",
                    )}
                  >
                    {roleLabel(image.role)}
                  </span>
                {/if}
              </div>
              <div {...style("flex min-w-0 items-start gap-1")}>
                <div {...style("grid min-w-0 flex-1 gap-0.5 select-text")}>
                  {@render nameField(image, true)}
                  <span {...style("px-2 text-xs text-muted tabular-nums")}>
                    {image.sourceInfo?.width ?? image.width}
                    ×
                    {image.sourceInfo?.height ?? image.height}
                  </span>
                  {#if image.sourceInfo}
                    <span {...style("px-2 text-[0.7rem] text-muted")}>
                      {formatSourceImageInfo(image.sourceInfo)}
                    </span>
                  {/if}
                </div>
                {@render imageMenu(image, true)}
              </div>
            </li>
          {/if}
        {/each}
      </ul>
    {:else if items.length}
      <ul {...style("item-list")}>
        {#each items as entry (entry.key)}
          {#if entry.upload}
            <li
              {...style("flex px-1 py-3 items-center gap-4 border-line border-b last:border-b-0")}
            >
              <UploadingFile upload={entry.upload} layout="image" />
            </li>
          {:else}
            {const image = $derived(entry.item)}
            <li
              {@attach actionMenuOnContextMenu}
              {...style(
                "grid px-1 py-3 grid-cols-[4.5rem_minmax(0,1fr)_minmax(9rem,13rem)_5.5rem_auto] items-center gap-4 border-line border-b press-row last:border-b-0",
                "max-editor-split:grid-cols-[4.5rem_minmax(0,1fr)_auto] max-editor-split:gap-x-3 max-editor-split:gap-y-2",
              )}
            >
              <div {...style("max-editor-split:row-span-2")}>
                {@render preview(image, "4.5rem")}
              </div>
              {@render nameField(image, false)}
              {#if manages}
                <select
                  {...style(
                    "form-control max-editor-split:col-start-2 max-editor-split:row-start-2",
                  )}
                  aria-label={$t`Role`}
                  value={image.role ?? ""}
                  onchange={(event) => {
                    void setRole(image, event.currentTarget.value as StringRole);
                  }}
                >
                  {#each roleOptions as roleOption (roleOption.role)}
                    <option value={roleOption.role}>{roleOption.label}</option>
                  {/each}
                </select>
              {:else}
                <span
                  {...style(
                    "text-sm text-muted select-text max-editor-split:col-start-2 max-editor-split:row-start-2",
                  )}
                >
                  {roleLabel(image.role) ?? ""}
                </span>
              {/if}
              <span
                {...style(
                  "text-right text-xs text-muted tabular-nums select-text max-editor-split:hidden",
                )}
              >
                <span {...style("block")}>
                  {image.sourceInfo?.width ?? image.width}
                  ×
                  {image.sourceInfo?.height ?? image.height}
                </span>
                {#if image.sourceInfo}
                  <span {...style("block text-[0.7rem]")}>
                    {formatSourceImageInfo(image.sourceInfo)}
                  </span>
                {/if}
                {#if image.sourceFile}
                  <span {...style("block truncate text-[0.7rem]")}>
                    {image.sourceFile.filename}
                  </span>
                {/if}
              </span>
              <div {...style("max-editor-split:col-start-3 max-editor-split:row-start-1")}>
                {@render imageMenu(image, false)}
              </div>
            </li>
          {/if}
        {/each}
      </ul>
    {:else if !empty || !manages}
      <EmptyFiles kind="image" label={empty ? emptyLabel : $t`No images yet`} />
    {:else}
      <button
        {...style(
          "drop-band disabled:opacity-55 actionable:afvh:bg-accent/6 actionable:afvh:border-accent",
        )}
        type="button"
        disabled={!canAdd}
        onclick={() => {
          uploadInput?.click();
        }}
      >
        <span {...style("icon-lucide--cloud-upload flex-none text-3xl text-accent-text")}></span>
        <span {...style("grid min-w-0 flex-1 gap-0.5")}>
          <strong {...style("text-base text-ink")}>
            {emptyLabel}
          </strong>
          <small>
            <!-- Hide drag-and-drop instructions on touch devices. -->
            <span {...style("touch:hidden")}>
              {$t`Drop files here, or choose them`}
            </span>
            <span {...style("not-touch:hidden")}>
              {$t`Tap to choose files`}
            </span>
          </small>
        </span>
      </button>
    {/if}

    {#if hasAttachments}
      {#key owner.id}
        <AttachmentSection bind:this={attachments} albumId={owner.id} hidden={empty} />
      {/key}
    {/if}
  </div>

  <ImageViewer {images} bind:index={viewerIndex} />

  <ConfirmDialog
    bind:element={deleteDialog}
    labelledby="delete-image-title"
    title={$t`Delete image?`}
    message={$t`This image and its generated variants will be moved to the trash, where you can restore them for ${TRASH_RETENTION_DAYS} days.`}
    confirmLabel={$t`Delete`}
    danger
    onconfirm={confirmDelete}
  />
{/if}
