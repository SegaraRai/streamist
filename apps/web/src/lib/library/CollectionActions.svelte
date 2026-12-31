<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import type { Collection } from "@streamist/client";
  import {
    formatReleaseDate,
    releaseDateFromText,
    type DiscNumberChange,
  } from "@streamist/core/library";
  import { TRASH_RETENTION_DAYS } from "@streamist/core/maintenance";
  import type { ArtistMergePreview } from "@streamist/core/management";
  import { imageFileAccept } from "@streamist/core/media";
  import { LONG_TEXT_MAX_LENGTH, TEXT_MAX_LENGTH } from "@streamist/core/text";
  import { Trans, msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getArtistMergePreview, applyArtistMerge } from "#lib/api.ts";
  import { LocalizedError, errorMessage, type UiMessage } from "#lib/i18n.ts";
  import {
    discDrafts,
    discPayload,
    listedDiscs,
    suggestedDiscNumbers,
    type DiscDrafts,
  } from "#lib/library/album-discs.ts";
  import { creditWordings } from "#lib/library/artist-credits.ts";
  import { collectionOptions } from "#lib/library/collection-options.svelte.ts";
  import { collectionFilesPath, collectionPath } from "#lib/library/collection-ref.ts";
  import {
    creditDrafts,
    creditPayload,
    creditsAreValid,
    type CreditDraft,
  } from "#lib/library/credits.ts";
  import type { WholeContents } from "#lib/library/library-contents.ts";
  import type { MergeTarget } from "#lib/library/library-reader.ts";
  import { collectionSubject } from "#lib/library/menu-subject.ts";
  import FormLoading from "#lib/loading/FormLoading.svelte";
  import { fresh, shown } from "#lib/loading/load.ts";
  import { Loaded } from "#lib/loading/loaded.svelte.ts";
  import { Task } from "#lib/loading/task.svelte.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import TagEditor from "#lib/tags/TagEditor.svelte";
  import ActionMenu from "#lib/ui/ActionMenu.svelte";
  import ActionSubmenu from "#lib/ui/ActionSubmenu.svelte";
  import Combobox from "#lib/ui/Combobox.svelte";
  import DestructiveConfirmDialog from "#lib/ui/DestructiveConfirmDialog.svelte";
  import { EditDraft } from "#lib/ui/edit-draft.svelte.ts";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";
  import ModalHeader from "#lib/ui/ModalHeader.svelte";
  import { scrollbar } from "#lib/ui/scrollbar.ts";
  import { fileUploadLabel } from "#lib/upload/status-label.ts";
  import { platform } from "#platform/client";

  import AddToPlaylistDialog from "./AddToPlaylistDialog.svelte";
  import AliasEditor from "./AliasEditor.svelte";
  import ArtistSplitDialog from "./ArtistSplitDialog.svelte";
  import CollectionPlaybackItems from "./CollectionPlaybackItems.svelte";
  import CreditEditor from "./CreditEditor.svelte";
  import { deleteAndLeave } from "./delete-and-leave.ts";
  import DiscEditor from "./DiscEditor.svelte";
  import { followReplacement } from "./follow-replacement.ts";
  import LanguageField from "./LanguageField.svelte";
  import LinkMenuItems from "./LinkMenuItems.svelte";
  import MergeDiscs from "./MergeDiscs.svelte";
  import MergeTargets from "./MergeTargets.svelte";
  import ReleaseDateInput from "./ReleaseDateInput.svelte";

  let {
    collection,
    context,
    contextMenu = false,
  }: {
    collection: Collection;
    /** Optional prefix to disambiguate menu IDs when the same collection appears multiple times on one page. */
    context?: string;
    /** When true, omits the trigger button and opens only as a context menu at the pointer. */
    contextMenu?: boolean;
  } = $props();

  const app = useApp();
  const client = app.client;

  const kind = $derived(collection.kind as "album" | "artist");
  const instanceId = $derived([context, collection.id].filter(Boolean).join("-"));

  let dialog = $state<HTMLDialogElement>();
  let moveTagsDialog = $state<HTMLDialogElement>();
  let mergeDialog = $state<HTMLDialogElement>();
  let splitDialog = $state<ArtistSplitDialog>();
  let deleteDialog = $state<HTMLDialogElement>();
  let movingTagIds = $state<string[]>([]);
  const movingTags = new Task();
  let title = $state("");
  let sortName = $state("");
  let language = $state("");
  let description = $state("");
  let releaseDate = $state("");
  let aliases = $state<string[]>([]);
  let wordings = $state.raw<string[]>([]);
  let aliasDraft = $state("");
  let credits = $state<CreditDraft[]>([]);
  let tagNames = $state<string[]>([]);
  let discs = $state.raw<DiscDrafts>({});
  let mergeTarget = $state("");
  let preserveCreditedAs = $state(true);
  let addingToPlaylist = $state(false);
  let artworkStatus = $state<UiMessage | null>(null);

  let artworkInput = $state<HTMLInputElement>();

  let selectedMergeTarget = $state.raw<MergeTarget>();
  /** Albums or artists with the most similar names, shown first in the merge dialog. */
  let nearMergeTargets = $state.raw<readonly MergeTarget[]>([]);

  const mergeTargets = collectionOptions(app.library, {
    kind: () => kind,
    exclude: () => collection.id,
    offer: () => nearMergeTargets,
    detail: ({ artist }) => artist,
  });

  /** The collection with all its tracks, while a dialog needs them. */
  const read = new Loaded<WholeContents>();
  const contents = $derived(shown(read.state));

  const affectedTracks = $derived(
    contents ? app.library.tracksForCollection(collection, contents) : [],
  );
  const affectedCount = $derived(
    contents
      ? affectedTracks.length
      : (collection.creditedTrackCount ?? collection.trackCount ?? 0),
  );

  /** Fallback message shown when no affected tracks can be listed. */
  const affectedNote = $derived.by(() => {
    switch (read.state.status) {
      case "idle":
        return "";
      case "loading":
        return $t`Loading…`;
      case "failed":
        return $t`Could not load this list.`;
      case "ready":
        return $t`No tracks are affected.`;
    }
  });

  /**
   * Refreshes the collection contents when opening a dialog, if available. Failures are not thrown
   * because the dialogs work without the contents.
   */
  function readContents(done?: (contents: WholeContents) => void) {
    const { id } = collection;
    void read.load(() => app.library.collectionContents(id), {
      keep: false,
      ...(done && { done }),
    });
  }

  const mergePreview = new Loaded<ArtistMergePreview>();
  const preview = $derived(fresh(mergePreview.state));
  let invalidCredits = $state(false);
  const saving = new Task();
  const draft = new EditDraft(app.unsaved, () => [
    title,
    sortName,
    language,
    description,
    releaseDate,
    [...aliases, aliasDraft.trim()],
    creditPayload(credits),
    tagNames,
    discPayload(discs),
  ]);
  const merging = new Task();

  /** Target album with all its tracks, used to determine existing disc numbers. */
  const mergeTargetRead = new Loaded<WholeContents>();
  const albumDiscs = $derived(
    kind === "album" && contents ? listedDiscs(contents, collection.id) : [],
  );
  const targetDiscs = $derived.by(() => {
    const target = fresh(mergeTargetRead.state);
    return target ? listedDiscs(target, mergeTarget) : null;
  });
  /** User overrides for the suggested disc number mappings. */
  let chosenDiscNumbers = $state.raw<readonly DiscNumberChange[]>([]);
  const discNumbers = $derived(
    suggestedDiscNumbers(albumDiscs, targetDiscs ?? []).map(
      (suggested) => chosenDiscNumbers.find(({ from }) => from === suggested.from) ?? suggested,
    ),
  );
  /** Whether both albums' discs have loaded, preventing unintended disc collisions. */
  const discsKnown = $derived(!!contents && !!targetDiscs);

  const mergeError = $derived(
    merging.error ??
      (mergePreview.state.status === "failed" ||
      (kind === "album" &&
        (read.state.status === "failed" || mergeTargetRead.state.status === "failed"))
        ? msg`Could not load the merge preview. Check your connection and try again.`
        : null),
  );

  const addedAliases = $derived(
    preview?.retainedArtist.aliases.filter(
      (alias) => !preview?.retainedArtist.previousAliases.includes(alias),
    ) ?? [],
  );
  const canMerge = $derived(
    !!selectedMergeTarget &&
      !merging.running &&
      (collection.kind === "album"
        ? discsKnown
        : !!preview &&
          preview.removedArtist.id === collection.id &&
          preview.retainedArtist.id === mergeTarget),
  );
  const mergeTracks = $derived(
    collection.kind === "artist" ? (preview?.tracks ?? []) : affectedTracks,
  );

  async function saveFiles(quality: "original" | "encoded") {
    artworkStatus = null;
    artworkUploadId = null;
    try {
      await app.library.exportArchive([collection.id], quality);
    } catch (cause) {
      artworkStatus = errorMessage(cause, msg`Could not export the files`);
    }
  }

  function openMoveTags() {
    movingTagIds = (collection.tags ?? []).map((tag) => tag.id);
    movingTags.error = null;
    moveTagsDialog?.showModal();
  }

  function toggleMoveTag(tagId: string) {
    movingTagIds = movingTagIds.includes(tagId)
      ? movingTagIds.filter((id) => id !== tagId)
      : [...movingTagIds, tagId];
  }

  async function submitMoveTags() {
    if (movingTagIds.length === 0) {
      return;
    }
    const moved = await movingTags.run(
      () => app.library.moveAlbumTagsToTracks(collection.id, movingTagIds),
      msg`Could not move the tags`,
    );
    if (moved) {
      moveTagsDialog?.close();
    }
  }

  /** Latest collection data for editing, since list data may be stale. */
  const edited = new Loaded<Collection>();
  const editable = $derived(edited.state.status === "ready");
  const editError = $derived(
    saving.error ??
      (edited.state.status === "failed"
        ? errorMessage(edited.state.error, msg`Could not load item details`)
        : null),
  );

  function edit() {
    const known = collection;
    invalidCredits = false;
    saving.error = null;
    wordings = [];
    // Displays cached data immediately and enables editing once fresh data loads.
    fill(known);
    void edited.load(() => app.library.latestCollection(known), {
      keep: false,
      done: fill,
    });
    if (known.kind === "album") {
      readContents();
    } else if (known.kind === "artist") {
      readContents((found) => {
        wordings = creditWordings(found, known.id).flatMap(({ creditedAs }) => creditedAs ?? []);
      });
    }
    dialog?.showModal();
  }

  function fill(from: Collection) {
    title = from.title;
    sortName = from.sortTitle ?? from.sortName ?? "";
    language = from.titleLanguage ?? from.nameLanguage ?? "";
    description = from.description ?? "";
    releaseDate = from.releaseDate ? formatReleaseDate(from.releaseDate) : "";
    aliases = [...(from.aliases ?? [])];
    aliasDraft = "";
    app.library.rememberArtists(from.credits ?? []);
    credits = creditDrafts(from.credits ?? []);
    tagNames = (from.tags ?? []).map((tag) => tag.name);
    discs = discDrafts(from.discs ?? []);
    draft.filled();
  }

  async function save() {
    if (!editable) {
      return;
    }
    if (collection.kind === "album" && !creditsAreValid(credits)) {
      invalidCredits = true;
      return;
    }
    if (await saving.run(saveCollection, msg`Could not save the changes`)) {
      dialog?.close();
    }
  }

  async function saveCollection() {
    await app.library.editCollection(
      kind,
      collection.id,
      collection.kind === "album"
        ? {
            title: title.trim(),
            sortTitle: sortName.trim() || null,
            titleLanguage: language.trim() || null,
            description: description.trim() || undefined,
            releaseDate: releaseDateFromText(releaseDate),
            credits: creditPayload(credits, app.library.artistNames),
            tagIds: await app.library.resolveTagIds(tagNames),
            discs: discPayload(discs),
          }
        : {
            name: title.trim(),
            aliases: [...aliases, aliasDraft]
              .map((alias) => alias.trim())
              .filter(
                (alias, index, list) =>
                  alias && alias !== title.trim() && list.indexOf(alias) === index,
              ),
            sortName: sortName.trim() || null,
            nameLanguage: language.trim() || null,
            description: description.trim() || undefined,
          },
    );
    aliasDraft = "";
  }

  function selectTarget(target: MergeTarget | undefined) {
    const { id } = collection;
    selectedMergeTarget = target;
    mergeTarget = target?.id ?? "";
    merging.error = null;
    chosenDiscNumbers = [];
    if (!target || collection.kind !== "artist") {
      mergePreview.clear();
      if (!target) {
        mergeTargetRead.clear();
        return;
      }
      if (read.state.status === "failed") {
        read.retry();
      }
      void mergeTargetRead.load(() => app.library.collectionContents(target.id), {
        keep: false,
      });
      return;
    }
    void mergePreview.load(() => getArtistMergePreview(client, id, target.id, preserveCreditedAs), {
      keep: false,
    });
  }

  function openMerge(target?: MergeTarget) {
    if (merging.running) {
      return;
    }
    preserveCreditedAs = true;
    if (kind === "album") {
      readContents();
    }
    selectTarget(target);
    mergeDialog?.showModal();
  }

  function openOtherMerge(near: readonly MergeTarget[]) {
    nearMergeTargets = near;
    openMerge();
  }

  async function confirmMerge() {
    const { user } = app;
    if (!canMerge || !user) {
      return;
    }
    // Merging can take the collection, and this menu with it, off the page.
    const goneId = collection.id;
    const replacement = {
      kind: collection.kind as "album" | "artist",
      id: mergeTarget,
    };
    const merged = await merging.run(
      async () => {
        if (!preview) {
          await app.library.mergeAlbums(goneId, replacement.id, discNumbers);
          mergeDialog?.close();
          return;
        }
        if (!(await applyArtistMerge(client, user.id, preview, preserveCreditedAs))) {
          throw new LocalizedError(
            msg`Your library changed. Review the updated preview before merging.`,
          );
        }
        mergePreview.clear();
        mergeDialog?.close();
        await app.sync().catch((error: unknown) => {
          app.error = errorMessage(error, msg`Could not refresh the library.`);
        });
      },
      msg`Could not merge.`,
    );
    if (merged) {
      await followReplacement(app, goneId, replacement);
    } else {
      mergePreview.clear();
    }
  }

  function openDelete() {
    readContents();
    deleteDialog?.showModal();
  }

  async function confirmDelete() {
    // Leaving the page can change the collection.
    const deleted = collection.kind as "album" | "artist";
    // The server refuses to delete a credited artist, so its page stays.
    if (deleted === "artist" && (await app.library.isCredited(collection.id))) {
      await app.library.deleteCollection(deleted, collection.id);
      return;
    }
    await deleteAndLeave(app, collection.id, deleted === "album" ? "/albums" : "/artists", (id) =>
      app.library.deleteCollection(deleted, id),
    );
  }

  let artworkUploadId = $state<string | null>(null);
  const artworkUpload = $derived(app.files.find(artworkUploadId));
  const menuStatus = $derived(
    !artworkUpload
      ? artworkStatus
      : artworkUpload.status === "done"
        ? msg`Artwork attached`
        : (artworkUpload.error ?? fileUploadLabel(artworkUpload)),
  );

  function artwork(file: File) {
    const { added } = app.files.add(
      { type: collection.kind, id: collection.id },
      [file],
      "artwork",
    );
    artworkUploadId = added[0]?.id ?? null;
    artworkStatus = added.length ? null : msg`This item has as many images as it can hold.`;
  }
</script>

{#snippet ellipsis()}
  <span {...style("icon-lucide--ellipsis flex-none text-xl")}></span>
{/snippet}

<ActionMenu
  id={`collection-actions-${instanceId}`}
  label={$t`Collection actions`}
  bordered
  trigger={contextMenu ? undefined : ellipsis}
  subject={collectionSubject(collection)}
>
  <CollectionPlaybackItems
    {collection}
    menuId={`collection-actions-${instanceId}`}
    onotherplaylists={() => {
      addingToPlaylist = true;
    }}
  />
  <div {...style("action-menu-divider")} role="separator"></div>
  {#if contextMenu && platform !== "native"}
    <LinkMenuItems href={client.href(collectionPath(collection))} />
  {/if}
  {#if app.canEditLibrary}
    <button
      {...style("action-menu-item")}
      type="button"
      aria-keyshortcuts="e"
      onclick={() => {
        edit();
      }}
    >
      <span {...style("icon-lucide--pencil")}></span>
      {$t`Edit metadata`}
    </button>
    <button
      {...style("action-menu-item")}
      type="button"
      aria-keyshortcuts="i"
      onclick={() => {
        void goto(client.href(collectionFilesPath(collection)));
      }}
    >
      <span {...style("icon-lucide--images")}></span>
      {collection.kind === "album" ? $t`Images and attachments` : $t`Manage images`}
    </button>
    {#if collection.kind === "album" && (collection.tags?.length ?? 0) > 0}
      <button
        {...style("action-menu-item")}
        type="button"
        aria-keyshortcuts="t"
        onclick={() => {
          openMoveTags();
        }}
      >
        <span {...style("icon-lucide--tags")}></span>
        {$t`Move tags to tracks`}
      </button>
    {/if}
    {#if collection.kind === "album" || collection.kind === "playlist"}
      <button
        {...style("action-menu-item")}
        type="button"
        aria-keyshortcuts="v"
        onclick={() => {
          void goto(client.href("/profiles"));
        }}
      >
        <span {...style("icon-lucide--users-round")}></span>
        {$t`Profile visibility`}
      </button>
    {/if}
    {#if !collection.artwork}
      <button
        {...style("action-menu-item")}
        type="button"
        aria-keyshortcuts="u"
        disabled={!app.mediaTransformAvailable}
        onclick={() => {
          artworkInput?.click();
        }}
      >
        <span {...style("icon-lucide--upload")}></span>
        {$t`Upload artwork`}
      </button>
    {/if}
    <input
      bind:this={artworkInput}
      {...style("sr-only")}
      type="file"
      disabled={!app.mediaTransformAvailable}
      accept={imageFileAccept}
      tabindex="-1"
      aria-hidden="true"
      onchange={(event) => {
        if (event.currentTarget.files?.[0]) {
          artwork(event.currentTarget.files[0]);
        }
      }}
    />
  {/if}
  {#if app.canExport}
    <ActionSubmenu
      id={`collection-save-${instanceId}`}
      label={$t`Export files`}
      shortcut="x"
      icon={style("icon-lucide--hard-drive-download")}
      disabled={!app.library.isPlayable(collection)}
    >
      <button
        {...style("action-menu-item")}
        type="button"
        onclick={() => {
          void saveFiles("original");
        }}
      >
        <span {...style("icon-lucide--file")}></span>
        {$t`Original`}
      </button>
      <button
        {...style("action-menu-item")}
        type="button"
        onclick={() => {
          void saveFiles("encoded");
        }}
      >
        <span {...style("icon-lucide--file-down")}></span>
        {$t`Encoded`}
      </button>
    </ActionSubmenu>
  {/if}
  {#if app.canEditLibrary}
    <ActionSubmenu
      id={`collection-merge-${instanceId}`}
      label={$t`Merge`}
      shortcut="m"
      icon={style("icon-lucide--merge")}
    >
      <MergeTargets {kind} id={collection.id} onselect={openMerge} onother={openOtherMerge} />
    </ActionSubmenu>
    {#if collection.kind === "artist"}
      <button
        {...style("action-menu-item")}
        type="button"
        disabled={collection.creditedTrackCount === 0 && !contents}
        onclick={() => {
          splitDialog?.open();
        }}
      >
        <span {...style("icon-lucide--split")}></span>
        {$t`Split…`}
      </button>
    {/if}
    <button
      {...style("text-danger action-menu-item")}
      type="button"
      aria-keyshortcuts="d"
      onclick={() => {
        openDelete();
      }}
    >
      <span {...style("icon-lucide--trash-2")}></span>
      {$t`Delete`}
    </button>
  {/if}
  {#if menuStatus}
    <small>
      {typeof menuStatus === "string" ? menuStatus : $t(menuStatus)}
    </small>
  {/if}
</ActionMenu>

<AddToPlaylistDialog
  bind:open={addingToPlaylist}
  id={`collection-actions-add-${instanceId}`}
  {collection}
/>

<ModalDialog
  bind:element={dialog}
  labelledby={`collection-dialog-title-${instanceId}`}
  wide={collection.kind === "album"}
  dismissible={false}
  {draft}
>
  <form
    {...style("modal-form")}
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <ModalHeader id={`collection-dialog-title-${instanceId}`}>
      {collection.kind === "artist" ? $t`Edit artist` : $t`Edit album`}
    </ModalHeader>
    <fieldset
      {...style("contents")}
      disabled={!editable}
      aria-busy={edited.state.status === "loading"}
    >
      <label {...style("form-field")}>
        {collection.kind === "artist" ? $t`Name` : $t`Title`}
        <input {...style("form-control")} required maxlength={TEXT_MAX_LENGTH} bind:value={title} />
      </label>
      <label {...style("form-field")}>
        {collection.kind === "artist" ? $t`Sort name` : $t`Sort title`}
        <input {...style("form-control")} maxlength={TEXT_MAX_LENGTH} bind:value={sortName} />
      </label>
      <LanguageField
        id={`collection-${instanceId}-language`}
        label={collection.kind === "artist" ? $t`Name language` : $t`Title language`}
        bind:value={language}
      />
      <label {...style("form-field")}>
        {$t`Description`}
        <textarea
          {...style("form-control")}
          maxlength={LONG_TEXT_MAX_LENGTH}
          bind:value={description}
        ></textarea>
      </label>
      {#if collection.kind === "album"}
        <label {...style("form-field")}>
          {$t`Release date`}
          <ReleaseDateInput bind:value={releaseDate} />
        </label>
        <CreditEditor bind:credits id={`album-${instanceId}`} />
        {#if invalidCredits && !creditsAreValid(credits)}
          <p {...style("text-danger")} role="alert">
            {$t`Choose an artist for every contributor and credit a primary artist`}
          </p>
        {/if}
        <DiscEditor bind:discs numbers={albumDiscs.map(({ discNumber }) => discNumber)} />
        <TagEditor bind:names={tagNames} id={`album-${instanceId}`} />
      {:else if collection.kind === "artist"}
        <AliasEditor
          bind:aliases
          bind:draft={aliasDraft}
          id={`artist-${instanceId}-alias`}
          artistName={title}
          {wordings}
        />
      {/if}
    </fieldset>
    {#if editError}
      <p {...style("text-sm text-danger")} role="alert">
        {typeof editError === "string" ? editError : $t(editError)}
      </p>
    {/if}
    <div {...style("modal-actions")}>
      <FormLoading of={edited} />
      <button
        {...style("button-secondary")}
        type="button"
        onclick={() => {
          dialog?.requestClose();
        }}
      >
        {$t`Cancel`}
      </button>
      <button {...style("button-primary")} type="submit" disabled={!editable || saving.running}>
        {saving.running ? $t`Saving…` : $t`Save`}
      </button>
    </div>
  </form>
</ModalDialog>

<ModalDialog bind:element={mergeDialog} labelledby={`collection-merge-title-${instanceId}`} wide>
  <form
    {...style("modal-form")}
    onsubmit={(event) => {
      event.preventDefault();
      void confirmMerge();
    }}
  >
    <ModalHeader id={`collection-merge-title-${instanceId}`}>
      {$t`Merge into`}
    </ModalHeader>
    {#if !selectedMergeTarget}
      <label {...style("form-field")}>
        {collection.kind === "album" ? $t`Album` : $t`Artist`}
        <Combobox
          id={`collection-merge-${instanceId}-target`}
          label={collection.kind === "album" ? $t`Album` : $t`Artist`}
          placeholder={collection.kind === "album" ? $t`Search albums` : $t`Search artists`}
          required
          options={mergeTargets.options}
          search={mergeTargets.search}
          selected={mergeTarget || null}
          onselect={(option) => {
            selectTarget({
              id: option.id,
              title: option.label,
              artist: option.detail,
            });
          }}
        />
      </label>
    {:else}
      <p {...style("text-muted leading-relaxed")}>
        {$t`Everything in the source will move into the target, and the source will be removed.`}
      </p>
      <div {...style("grid gap-3 split:grid-cols-2")}>
        <article {...style("p-3 bg-raised rounded-ui-md border border-line")}>
          <span {...style("detail-label")}>
            {$t`Source`}
          </span>
          <strong {...style("block truncate mt-1")}>
            {preview?.removedArtist.name ?? collection.title}
          </strong>
          {#if collection.artist}
            <span {...style("block truncate text-sm text-muted")}>
              {collection.artist}
            </span>
          {/if}
        </article>
        <article {...style("p-3 bg-raised rounded-ui-md border border-line")}>
          <span {...style("detail-label")}>
            {$t`Target`}
          </span>
          <strong {...style("block truncate mt-1")}>
            {preview?.retainedArtist.name ?? selectedMergeTarget.title}
          </strong>
          {#if selectedMergeTarget.artist}
            <span {...style("block truncate text-sm text-muted")}>
              {selectedMergeTarget.artist}
            </span>
          {/if}
        </article>
      </div>
      {#if collection.kind === "artist"}
        <label {...style("flex items-start gap-2.5 text-sm")}>
          <input
            type="checkbox"
            {...style("mt-0.5")}
            checked={preserveCreditedAs}
            disabled={merging.running}
            onchange={(event) => {
              preserveCreditedAs = event.currentTarget.checked;
              selectTarget(selectedMergeTarget);
            }}
          />
          <span>
            <Trans>
              Keep <strong>{collection.title}</strong> as the credited name on migrated albums and
              tracks
            </Trans>
          </span>
        </label>
      {/if}
      {#if mergeError}
        <p role="alert" {...style("text-sm text-danger")}>
          {typeof mergeError === "string" ? mergeError : $t(mergeError)}
        </p>
        <button
          {...style("button-secondary")}
          type="button"
          onclick={() => {
            selectTarget(selectedMergeTarget);
          }}
        >
          {$t`Try again`}
        </button>
      {:else if collection.kind === "artist" ? !preview : !discsKnown}
        <p role="status">
          {$t`Loading…`}
        </p>
      {:else}
        {#if collection.kind === "album" && targetDiscs}
          <MergeDiscs
            source={albumDiscs}
            target={targetDiscs}
            changes={discNumbers}
            disabled={merging.running}
            onchange={(change) => {
              chosenDiscNumbers = [
                ...chosenDiscNumbers.filter(({ from }) => from !== change.from),
                change,
              ];
            }}
          />
        {/if}
        {#if preview}
          {#if addedAliases.length}
            <section {...style("grid gap-1.5")}>
              <h3 {...style("text-sm font-semibold")}>
                {$t`New aliases`}
              </h3>
              <ul {...style("flex flex-wrap gap-1.5 list-none")}>
                {#each addedAliases as alias}
                  <li {...style("chip")}>{alias}</li>
                {/each}
              </ul>
            </section>
          {/if}
          {#if preview.removedArtist.description || preview.removedArtist.sortName}
            <section {...style("action-details-card")}>
              <h3 {...style("text-sm text-danger font-semibold")}>
                {$t`Not carried over`}
              </h3>
              {#if preview.removedArtist.sortName}
                <p>
                  <Trans>Sort name: <strong>{preview.removedArtist.sortName}</strong></Trans>
                </p>
              {/if}
              {#if preview.removedArtist.description}
                <p {@attach scrollbar()} {...style("overflow-auto max-h-32 whitespace-pre-wrap")}>
                  {preview.removedArtist.description}
                </p>
              {/if}
            </section>
          {/if}
          {#if preview.images.length}
            <section {...style("action-details-card")}>
              <h3 {...style("text-sm font-semibold")}>
                {$t`Images (${app.formatCount(preview.images.length)})`}
              </h3>
              <ul {@attach scrollbar()} {...style("overflow-auto max-h-32 text-sm text-muted")}>
                {#each preview.images as image (image.id)}
                  <li>
                    {image.name}
                    {#if image.previousRole && !image.role}
                      <span {...style("block text-xs")}>
                        {image.previousRole === "artwork"
                          ? $t`Target artwork takes precedence`
                          : $t`Target background takes precedence`}
                      </span>
                    {/if}
                  </li>
                {/each}
              </ul>
            </section>
          {/if}
        {/if}
        <section {...style("action-details-card")}>
          <h3 {...style("text-sm font-semibold")}>
            {$t`Affected albums`}
          </h3>
          {#if collection.kind === "album"}
            <p {...style("text-sm text-muted")}>{collection.title} → {selectedMergeTarget.title}</p>
          {:else if preview?.albums.length}
            <ul {...style("grid gap-1 text-sm text-muted")}>
              {#each preview.albums as album (album.id)}
                <li>{album.title}</li>
              {/each}
            </ul>
          {:else}
            <p {...style("text-sm text-muted")}>
              {$t`No albums are affected.`}
            </p>
          {/if}
        </section>
        <section {...style("action-details-card")}>
          <h3 {...style("text-sm font-semibold")}>
            {$t`Affected tracks (${app.formatCount(mergeTracks.length)})`}
          </h3>
          {#if mergeTracks.length > 0}
            <ul {@attach scrollbar()} {...style("overflow-auto max-h-56 text-sm text-muted")}>
              {#each mergeTracks as track}
                <li {...style("py-1.5 border-line border-b last:border-b-0")}>
                  {track.title}
                </li>
              {/each}
            </ul>
          {:else}
            <p {...style("text-sm text-muted")}>
              {$t`No tracks are affected.`}
            </p>
          {/if}
        </section>
      {/if}
    {/if}
    <div {...style("modal-actions")}>
      <button
        {...style("button-secondary")}
        type="button"
        disabled={merging.running}
        onclick={() => {
          mergeDialog?.close();
        }}
      >
        {$t`Cancel`}
      </button>
      <button {...style("button-danger")} type="submit" disabled={!canMerge || !!mergeError}>
        {$t`Merge`}
      </button>
    </div>
  </form>
</ModalDialog>

{#if collection.kind === "artist"}
  <ArtistSplitDialog
    bind:this={splitDialog}
    artist={collection}
    id={`artist-split-${instanceId}`}
  />
{/if}

<ModalDialog bind:element={moveTagsDialog} labelledby={`collection-move-tags-title-${instanceId}`}>
  <form
    {...style("modal-form")}
    onsubmit={(event) => {
      event.preventDefault();
      void submitMoveTags();
    }}
  >
    <ModalHeader id={`collection-move-tags-title-${instanceId}`}>
      {$t`Move tags to tracks`}
    </ModalHeader>
    <p {...style("text-muted leading-relaxed")}>
      {$t`Adds the chosen tags to every track on this album and removes them from the album. You can then remove a tag from individual tracks.`}
    </p>
    <div {...style("grid gap-2")}>
      {#each collection.tags ?? [] as tag (tag.id)}
        <label {...style("flex items-center gap-2.5 text-sm")}>
          <input
            type="checkbox"
            checked={movingTagIds.includes(tag.id)}
            onchange={() => {
              toggleMoveTag(tag.id);
            }}
          />
          <span>{tag.name}</span>
        </label>
      {/each}
    </div>
    {#if movingTags.error}
      <p role="alert" {...style("text-danger")}>
        {typeof movingTags.error === "string" ? movingTags.error : $t(movingTags.error)}
      </p>
    {/if}
    <div {...style("modal-actions")}>
      <button
        {...style("button-secondary")}
        type="button"
        disabled={movingTags.running}
        onclick={() => {
          moveTagsDialog?.close();
        }}
      >
        {$t`Cancel`}
      </button>
      <button
        {...style("button-primary")}
        type="submit"
        disabled={movingTags.running || movingTagIds.length === 0}
      >
        {movingTags.running ? $t`Moving…` : $t`Move to tracks`}
      </button>
    </div>
  </form>
</ModalDialog>

<DestructiveConfirmDialog
  bind:element={deleteDialog}
  labelledby={`collection-delete-title-${instanceId}`}
  title={collection.kind === "album" ? $t`Delete album?` : $t`Delete artist?`}
  onconfirm={confirmDelete}
>
  {#snippet children()}
    {#if collection.kind === "album"}
      <p {...style("text-muted leading-relaxed")}>
        {$t`The album and the following tracks will be moved to the trash, where you can restore them for ${TRASH_RETENTION_DAYS} days.`}
      </p>
    {:else}
      <p {...style("text-muted leading-relaxed")}>
        {$t`The artist will be moved to the trash, where you can restore it for ${TRASH_RETENTION_DAYS} days. It is removed only when no albums or tracks reference it.`}
      </p>
    {/if}
    <section {...style("action-details-card")}>
      <span {...style("detail-label")}>
        {collection.kind === "album" ? $t`Album` : $t`Artist`}
      </span>
      <strong>
        {collection.title}
      </strong>
    </section>
    <section {...style("action-details-card")}>
      <h3 {...style("text-sm font-semibold")}>
        {collection.kind === "album"
          ? $t`Tracks (${app.formatCount(affectedCount)})`
          : $t`Referenced tracks (${app.formatCount(affectedCount)})`}
      </h3>
      {#if affectedTracks.length > 0}
        <ul {@attach scrollbar()} {...style("overflow-auto max-h-56 text-sm text-muted")}>
          {#each affectedTracks as track}
            <li {...style("py-1.5 border-line border-b last:border-b-0")}>
              {track.title}
            </li>
          {/each}
        </ul>
      {:else}
        <p {...style("text-sm text-muted")}>
          {affectedNote}
        </p>
      {/if}
    </section>
  {/snippet}
</DestructiveConfirmDialog>
