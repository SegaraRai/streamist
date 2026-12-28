<script lang="ts">
  import type { Collection } from "@streamist/client";
  import { artistNameKey } from "@streamist/core/library";
  import type { ArtistSplitPreview } from "@streamist/core/management";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { applyArtistSplit, getArtistSplitPreview, uuidV7 } from "#lib/api.ts";
  import { errorMessage, type UiMessage } from "#lib/i18n.ts";
  import type { CreditDraft } from "#lib/library/credits.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";
  import ModalHeader from "#lib/ui/ModalHeader.svelte";
  import { scrollbar } from "#lib/ui/scrollbar.ts";

  import { artistNamed, splitRequest, suggestSplit, type SuggestedPart } from "./artist-split.ts";
  import CreditEditor from "./CreditEditor.svelte";
  import { followReplacement } from "./follow-replacement.ts";

  const app = useApp();
  const client = app.client;

  let { artist, id }: { artist: Collection; id: string } = $props();

  let element = $state<HTMLDialogElement>();
  let credits = $state<CreditDraft[]>([]);
  let created = $state<Record<string, string>>({});
  let wordings = $state.raw<
    {
      creditedAs: string | null;
      count: number;
    }[]
  >([]);
  let chosen = $state<(string | null)[]>([]);
  let reviewed = $state.raw<{
    key: string;
    preview: ArtistSplitPreview;
  }>();
  let error = $state<UiMessage | null>(null);
  let busy = $state(false);

  const request = $derived(
    splitRequest(
      artist.id,
      chosen,
      credits,
      created,
      new Map([
        ...app.library.artists().map(({ id: artistId, title }) => [artistId, title] as const),
        ...Object.entries(created),
      ]),
    ),
  );
  const requestKey = $derived(JSON.stringify(request));
  // An edit makes the preview outdated.
  const preview = $derived(reviewed?.key === requestKey ? reviewed.preview : undefined);
  const affected = $derived(preview ? [...preview.albums, ...preview.tracks] : []);
  const changedLines = $derived(
    affected.filter(({ before, after }) => before.artistLine !== after.artistLine),
  );

  /** Every wording the artist is credited by, with the number of albums and tracks using it. */
  function creditWordings() {
    const counts = new Map<string | null, number>();
    const albums = app.library.collections.filter(({ kind }) => kind === "album");
    for (const { credits: list } of [...albums, ...app.library.tracks]) {
      const used = new Set(
        (list ?? [])
          .filter(({ artistId }) => artistId === artist.id)
          .map(({ creditedAs }) => creditedAs ?? null),
      );
      for (const creditedAs of used) {
        counts.set(creditedAs, (counts.get(creditedAs) ?? 0) + 1);
      }
    }
    return [...counts].map(([creditedAs, count]) => ({
      creditedAs,
      count,
    }));
  }

  /** Drafts credits from the artist's name, using artists of the library where the names match. */
  function suggestedCredits(): CreditDraft[] {
    const others = app.library.collections.filter(
      (other) => other.kind === "artist" && other.id !== artist.id,
    );
    const counts = new Map<string, number>();
    const albums = app.library.collections.filter(({ kind }) => kind === "album");
    for (const { credits: list } of [...albums, ...app.library.tracks]) {
      for (const { artistId } of list ?? []) {
        counts.set(artistId, (counts.get(artistId) ?? 0) + 1);
      }
    }
    const names = new Set(
      others.flatMap(({ title, aliases }) => [title, ...(aliases ?? [])].map(artistNameKey)),
    );
    const parts: SuggestedPart[] = suggestSplit(artist.title, (name) =>
      names.has(artistNameKey(name)),
    ) ?? [
      { name: "", role: "primary" },
      { name: "", role: "primary" },
    ];
    return parts.map(({ name, ...part }, index) => {
      const existing = name ? artistNamed(name, others, counts) : undefined;
      const newId = existing || !name ? "" : uuidV7();
      if (newId) {
        created[newId] = name;
      }
      return {
        key: `${id}-part-${String(index)}`,
        artistId: existing?.id ?? newId,
        ...part,
      };
    });
  }

  export function open() {
    created = {};
    credits = suggestedCredits();
    wordings = creditWordings();
    chosen = wordings.some(({ creditedAs }) => creditedAs === null)
      ? [null]
      : wordings.map(({ creditedAs }) => creditedAs);
    reviewed = undefined;
    error = null;
    element?.showModal();
  }

  async function submit() {
    if (!request || busy) {
      return;
    }
    busy = true;
    error = null;
    try {
      if (!preview) {
        const key = requestKey;
        reviewed = {
          key,
          preview: await getArtistSplitPreview(client, request),
        };
        return;
      }
      if (!app.user) {
        return;
      }
      if (!(await applyArtistSplit(client, app.user.id, preview.revision, request))) {
        reviewed = undefined;
        error = msg`Your library changed. Preview the split again.`;
        return;
      }
      // The sync below can take the artist, and this dialog with it, off the page.
      const { deleted, id: sourceId } = preview.sourceArtist;
      const [first] = request.parts;
      element?.close();
      await app.sync().catch((cause: unknown) => {
        app.error = errorMessage(cause, msg`Could not refresh the library.`);
      });
      if (deleted && first) {
        await followReplacement(app, sourceId, {
          kind: "artist",
          id: first.artistId,
        });
      }
    } catch (cause) {
      reviewed = undefined;
      error = errorMessage(cause, msg`Could not split the artist.`);
    } finally {
      busy = false;
    }
  }
</script>

<ModalDialog bind:element labelledby={`artist-split-title-${id}`} wide dismissible={false}>
  <form
    {...style("modal-form")}
    onsubmit={(event) => {
      event.preventDefault();
      void submit();
    }}
  >
    <ModalHeader id={`artist-split-title-${id}`}>
      {$t`Split ${artist.title}`}
    </ModalHeader>
    <p {...style("text-muted leading-relaxed")}>
      {$t`Replaces this artist's credits with the artists below. The first primary artist inherits the original role and separator. This cannot be undone.`}
    </p>
    <fieldset {...style("contents")} disabled={busy}>
      {#if wordings.length > 1 || wordings[0]?.creditedAs}
        <fieldset {...style("grid gap-1.5 text-sm")}>
          <legend {...style("mb-1.5 font-semibold")}>
            {$t`Credits to split`}
          </legend>
          {#each wordings as { creditedAs, count } (creditedAs)}
            <label {...style("flex items-start gap-2.5")}>
              <input {...style("mt-0.5")} type="checkbox" value={creditedAs} bind:group={chosen} />
              <span {...style("min-w-0 wrap-break-word")}>
                {creditedAs ?? $t`Artist name (${artist.title})`}
                <span {...style("text-muted")}>({app.formatCount(count)})</span>
              </span>
            </label>
          {/each}
        </fieldset>
      {/if}
      <CreditEditor bind:credits bind:created {id} />
    </fieldset>
    {#if error}
      <p role="alert" {...style("text-sm text-danger")}>
        {typeof error === "string" ? error : $t(error)}
      </p>
    {/if}
    {#if preview}
      {#each preview.artists as part (part.id)}
        {#if part.conflicts.length > 0}
          <p role="alert" {...style("text-sm text-danger")}>
            {part.created
              ? $t`${part.name} already exists. Choose the existing artist to avoid a duplicate.`
              : $t`${part.name} shares a name or alias with ${part.conflicts.map(({ name }) => name).join(", ")}.`}
          </p>
        {/if}
      {/each}
      <section {...style("action-details-card")}>
        <h3 {...style("text-sm font-semibold")}>
          {$t`Changed artist lines (${app.formatCount(changedLines.length)} of ${app.formatCount(affected.length)})`}
        </h3>
        {#if changedLines.length > 0}
          <ul {@attach scrollbar()} {...style("overflow-auto max-h-56 text-sm text-muted")}>
            {#each changedLines as { id: itemId, title, before, after } (itemId)}
              <li {...style("py-1.5 border-line border-b last:border-b-0")}>
                <span {...style("text-ink")}>{title}</span><br />
                {before.artistLine} → {after.artistLine}
              </li>
            {/each}
          </ul>
        {:else}
          <p {...style("text-sm text-muted")}>
            {$t`No album or track artist lines will change.`}
          </p>
        {/if}
      </section>
      <p {...style("text-sm text-muted")}>
        {preview.sourceArtist.deleted
          ? $t`${artist.title} will be deleted.`
          : $t`${artist.title} will be kept because it is still referenced by credits, aliases, images, a description, or the trash.`}
      </p>
    {/if}
    <div {...style("modal-actions")}>
      <button
        {...style("button-secondary")}
        type="button"
        disabled={busy}
        onclick={() => {
          element?.close();
        }}
      >
        {$t`Cancel`}
      </button>
      <button
        {...style(preview ? "button-danger" : "button-primary")}
        type="submit"
        disabled={!request || busy}
      >
        {preview ? $t`Split` : $t`Preview`}
      </button>
    </div>
  </form>
</ModalDialog>
