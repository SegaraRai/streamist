<script lang="ts">
  import type { Collection } from "@streamist/client";
  import { ARTISTS_NAMED_MAX } from "@streamist/core/api";
  import { artistNameKey } from "@streamist/core/library";
  import type { ArtistSplitPreview } from "@streamist/core/management";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { applyArtistSplit, getArtistSplitPreview, uuidV7 } from "#lib/api.ts";
  import { LocalizedError, errorMessage } from "#lib/i18n.ts";
  import { creditRoleNames } from "#lib/library/credit-role-names.ts";
  import { creditPayload, type CreditDraft } from "#lib/library/credits.ts";
  import { Loaded } from "#lib/loading/loaded.svelte.ts";
  import { Task } from "#lib/loading/task.svelte.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { EditDraft } from "#lib/ui/edit-draft.svelte.ts";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";
  import ModalHeader from "#lib/ui/ModalHeader.svelte";
  import { scrollbar } from "#lib/ui/scrollbar.ts";

  import { creditWordings, type CreditWording } from "./artist-credits.ts";
  import { artistNamed, splitRequest, suggestSplit, type SuggestedPart } from "./artist-split.ts";
  import CreditEditor from "./CreditEditor.svelte";
  import { followReplacement } from "./follow-replacement.ts";

  /** Maximum number of lookup rounds for discovering related artist names. */
  const LOOKUP_ROUNDS = 4;

  let {
    artist,
    id,
  }: {
    artist: Collection;
    id: string;
  } = $props();

  const app = useApp();
  const client = app.client;

  let element = $state<HTMLDialogElement>();
  let credits = $state<CreditDraft[]>([]);
  let created = $state<Record<string, string>>({});
  let wordings = $state.raw<CreditWording[]>([]);
  let chosen = $state<(string | null)[]>([]);
  let reviewed = $state.raw<{
    key: string;
    preview: ArtistSplitPreview;
  }>();

  const splitting = new Task();
  const busy = $derived(splitting.running);
  const draft = new EditDraft(app.unsaved, () => [
    chosen,
    creditPayload(credits),
    Object.values(created),
  ]);
  /** Initial artist and credit data for the split dialog. */
  const start = new Loaded<{
    credits: CreditDraft[];
    wordings: CreditWording[];
  }>();
  const error = $derived(
    splitting.error ??
      (start.state.status === "failed"
        ? errorMessage(start.state.error, msg`Could not load the artist's credits`)
        : null),
  );

  const request = $derived(
    splitRequest(
      artist.id,
      chosen,
      credits,
      created,
      new Map([...app.library.artistNames, ...Object.entries(created)]),
    ),
  );
  const requestKey = $derived(JSON.stringify(request));
  // An edit makes the preview outdated.
  const preview = $derived(reviewed?.key === requestKey ? reviewed.preview : undefined);
  const affected = $derived(preview ? [...preview.albums, ...preview.tracks] : []);
  const changedLines = $derived(
    affected.filter(({ before, after }) => before.artistLine !== after.artistLine),
  );

  /** Drafts credits from the artist's name, using artists of the library where the names match. */
  async function suggestedCredits(): Promise<CreditDraft[]> {
    const asked = new Set<string>();
    let others: Awaited<ReturnType<typeof app.library.artistsNamed>> = [];
    let parts: SuggestedPart[] | null = null;
    // Names to look up are discovered iteratively as split candidates are evaluated.
    for (let round = 0; round < LOOKUP_ROUNDS; round += 1) {
      const names = new Set(
        others.flatMap(({ title, aliases }) => [title, ...aliases].map(artistNameKey)),
      );
      const before = asked.size;
      parts = suggestSplit(artist.title, (name) => {
        asked.add(name);
        return names.has(artistNameKey(name));
      });
      for (const { name } of parts ?? []) {
        asked.add(name);
      }
      if (asked.size === before) {
        break;
      }
      others = (await app.library.artistsNamed([...asked].slice(0, ARTISTS_NAMED_MAX))).filter(
        (other) => other.id !== artist.id,
      );
    }
    parts ??= [
      { name: "", role: "primary" },
      { name: "", role: "primary" },
    ];
    const counts = new Map(others.map((other) => [other.id, other.credits]));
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

  /** Formats credit roles with their numbers of albums and tracks, such as "Composer (3)". */
  function leftOutText(roles: ArtistSplitPreview["artists"][number]["leftOutOf"]) {
    return roles
      .map(
        ({ role, albums, tracks }) =>
          `${$t(creditRoleNames[role])} (${app.formatCount(albums + tracks)})`,
      )
      .join(", ");
  }

  export function open() {
    created = {};
    credits = [];
    wordings = [];
    chosen = [];
    reviewed = undefined;
    splitting.error = null;
    const artistId = artist.id;
    element?.showModal();
    void start.load(
      async () => {
        const [suggested, contents] = await Promise.all([
          suggestedCredits(),
          app.library.collectionContents(artistId),
        ]);
        return {
          credits: suggested,
          wordings: creditWordings(contents, artistId),
        };
      },
      {
        keep: false,
        done: (read) => {
          credits = read.credits;
          wordings = read.wordings;
          chosen = wordings.some(({ creditedAs }) => creditedAs === null)
            ? [null]
            : wordings.map(({ creditedAs }) => creditedAs);
          draft.filled();
        },
      },
    );
  }

  /** Previews the split, or applies it as it was previewed. */
  async function submit() {
    if (!request) {
      return;
    }
    const asked = request;
    const done = await splitting.run(
      async () => {
        if (!preview) {
          const key = requestKey;
          reviewed = {
            key,
            preview: await getArtistSplitPreview(client, asked),
          };
          return;
        }
        if (!app.user) {
          return;
        }
        if (!(await applyArtistSplit(client, app.user.id, preview.revision, asked))) {
          throw new LocalizedError(msg`Your library changed. Preview the split again.`);
        }
        // The sync below may remove the artist and unmount this dialog.
        const { deleted, id: sourceId } = preview.sourceArtist;
        const [first] = asked.parts;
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
      },
      msg`Could not split the artist.`,
    );
    if (!done) {
      reviewed = undefined;
    }
  }
</script>

<ModalDialog bind:element labelledby={`artist-split-title-${id}`} wide dismissible={false} {draft}>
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
      {#if start.state.status !== "ready"}
        {#if start.state.status === "loading"}
          <!-- Most artists are split in two. -->
          <div {...style("grid gap-3")} role="status">
            <span {...style("sr-only")}>{$t`Loading…`}</span>
            {#each { length: 2 }}
              <span {...style("h-24 bg-raised rounded-ui-md")}></span>
            {/each}
          </div>
        {/if}
      {:else}
        <CreditEditor bind:credits bind:created {id} />
      {/if}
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
        {#if part.leftOutOf.length > 0}
          <p {...style("text-sm")}>
            {$t`${part.name} will not be added to these credits: ${leftOutText(part.leftOutOf)}`}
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
          element?.requestClose();
        }}
      >
        {$t`Cancel`}
      </button>
      <button
        {...style(preview ? "button-danger" : "button-primary")}
        type="submit"
        disabled={!request || busy || start.state.status !== "ready"}
      >
        {preview ? $t`Split` : $t`Preview`}
      </button>
    </div>
  </form>
</ModalDialog>
