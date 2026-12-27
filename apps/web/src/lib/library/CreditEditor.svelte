<script lang="ts">
  import type { MessageDescriptor } from "@lingui/core";
  import {
    CREDIT_ROLES,
    defaultLeadingJoin,
    formatArtistCredits,
    isArtistLineCredit,
  } from "@streamist/core/library";
  import {
    LEADING_JOIN_MAX_LENGTH,
    ROLE_LABEL_MAX_LENGTH,
    TEXT_MAX_LENGTH,
  } from "@streamist/core/text";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { tick } from "svelte";

  import { uuidV7 } from "#lib/api.ts";
  import { errorMessage } from "#lib/i18n.ts";
  import { creditRoleNames } from "#lib/library/credit-role-names.ts";
  import { moveCredit, neighbouringCredit, type CreditDraft } from "#lib/library/credits.ts";
  import { collectionKeywords } from "#lib/search/keywords.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Combobox from "#lib/ui/Combobox.svelte";

  const app = useApp();

  let {
    credits = $bindable(),
    created = $bindable(),
    id,
  }: {
    credits: CreditDraft[];
    /**
     * Names of artists to create later, by ID. When given, a new artist is only recorded here
     * instead of being added to the library.
     */
    created?: Record<string, string>;
    id: string;
  } = $props();

  let nextKey = 0;

  // Populate artist options from library collections, matching the album editor.
  const artistOptions = $derived([
    ...Object.entries(created ?? {}).map(([artistId, name]) => ({
      id: artistId,
      label: name,
      detail: $t`New artist`,
    })),
    ...app.library.collections
      .filter((collection) => collection.kind === "artist")
      .map((artist) => ({
        id: artist.id,
        label: artist.title,
        keywords: collectionKeywords(artist),
      })),
  ]);

  const artistNames = $derived(
    new Map<string, string>([
      ...app.library.artists().map((artist) => [artist.id, artist.title] as const),
      ...Object.entries(created ?? {}),
    ]),
  );

  const artistLine = $derived(
    formatArtistCredits(
      credits
        .filter(({ artistId }) => artistId)
        .map(({ artistId, role, creditedAs, leadingJoin }) => ({
          artistName: artistNames.get(artistId) ?? "",
          role,
          creditedAs: creditedAs?.trim() || null,
          leadingJoin: leadingJoin || null,
        })),
    ),
  );

  let announcement = $state<MessageDescriptor | null>(null);

  /** Moves a credit and keeps the focus, which the browser drops when the row moves. */
  async function move(credit: CreditDraft, direction: -1 | 1) {
    if (!neighbouringCredit(credits, credit, direction)) {
      return;
    }
    const focused = document.activeElement;
    credits = moveCredit(credits, credit.key, direction);
    const name = credit.creditedAs?.trim() || artistNames.get(credit.artistId);
    announcement = name ? msg`Moved ${name}` : null;
    await tick();
    const target =
      focused instanceof HTMLButtonElement && focused.disabled
        ? focused.parentElement?.querySelector<HTMLButtonElement>("button:enabled")
        : focused;
    if (target instanceof HTMLElement) {
      target.focus();
    }
  }

  /** Alt with an arrow moves the credit, except where it opens a list of options. */
  function moveByKey(event: KeyboardEvent, credit: CreditDraft) {
    const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    const opensList =
      event.target instanceof Element && event.target.closest("select, [role=combobox]");
    if (!direction || !event.altKey || opensList) {
      return;
    }
    event.preventDefault();
    void move(credit, direction);
  }

  /** Creates a new artist with `name` and assigns it to `credit`. */
  async function createArtist(credit: CreditDraft, name: string) {
    if (created) {
      const artistId = uuidV7();
      created = { ...created, [artistId]: name.trim() };
      credit.artistId = artistId;
      return;
    }
    try {
      const artistId = await app.library.createArtist(name);
      if (artistId) {
        credit.artistId = artistId;
      }
    } catch (cause) {
      app.error = errorMessage(cause, msg`Could not create the artist`);
    }
  }

  function addCredit() {
    credits = [
      ...credits,
      {
        key: `${id}-credit-${nextKey++}`,
        artistId: "",
        role: credits.some(({ role }) => role === "primary") ? "featured" : "primary",
      },
    ];
  }

  function removeCredit(key: string) {
    credits = credits.filter((credit) => credit.key !== key);
  }
</script>

<fieldset {...style("grid min-w-0 p-4 gap-3 rounded-ui-md border border-line")}>
  <legend {...style("px-1.5 text-ink font-bold")}>
    {$t`Credits`}
  </legend>
  <p {...style("sr-only")} aria-live="polite">{announcement ? $t(announcement) : ""}</p>
  {#if artistLine}
    <p {...style("text-sm text-muted wrap-break-word")}>
      {$t`Shown as`}:
      <span {...style("text-ink whitespace-pre-wrap")}>{artistLine}</span>
    </p>
  {/if}
  {#each credits as credit (credit.key)}
    {const artistTitle = $derived(artistNames.get(credit.artistId))}
    {const isRequiredCredit = $derived(
      credit.role === "primary" && credits.filter(({ role }) => role === "primary").length === 1,
    )}
    <!-- The credit this one joins: "A & B feat. C" in the artist line, "Composer: A & B" in a role. -->
    {const previousCredit = $derived(neighbouringCredit(credits, credit, -1))}
    {const nextCredit = $derived(neighbouringCredit(credits, credit, 1))}
    {const showSeparator = $derived(Boolean(previousCredit))}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      {...style("grid p-3 gap-2.5 bg-raised/50 rounded-ui-sm border border-line/70")}
      onkeydown={(event) => {
        moveByKey(event, credit);
      }}
    >
      <div
        {...style(
          "grid grid-cols-[6rem_minmax(0,1fr)_auto] items-end gap-3 max-editor-split:grid-cols-[minmax(0,1fr)_auto]",
        )}
      >
        {#if showSeparator}
          <label {...style("form-field max-editor-split:col-span-full")}>
            <span>
              {$t`Separator`}
            </span>
            <input
              {...style("form-control")}
              maxlength={LEADING_JOIN_MAX_LENGTH}
              placeholder={previousCredit && isArtistLineCredit(credit)
                ? defaultLeadingJoin(credit, previousCredit)
                : ", "}
              bind:value={credit.leadingJoin}
            />
          </label>
        {/if}
        <!-- Span across the separator column when this is the first credit in its group. -->
        <label {...style("form-field", !showSeparator && "editor-split:col-span-2")}>
          <span>{$t`Artist`}</span>
          <Combobox
            id={`${credit.key}-artist`}
            label={$t`Artist`}
            placeholder={$t`Search or create an artist`}
            maxlength={TEXT_MAX_LENGTH}
            required
            options={artistOptions}
            selected={credit.artistId || null}
            onselect={(option) => {
              credit.artistId = option.id;
            }}
            oncreate={(name) => {
              void createArtist(credit, name);
            }}
          />
        </label>
        <div {...style("flex mb-px")}>
          {#if previousCredit || nextCredit}
            {#each [-1, 1] as const as direction}
              <button
                {...style("button-icon")}
                type="button"
                disabled={!(direction === -1 ? previousCredit : nextCredit)}
                aria-keyshortcuts={direction === -1 ? "Alt+ArrowUp" : "Alt+ArrowDown"}
                aria-label={direction === -1
                  ? artistTitle
                    ? $t`Move ${artistTitle} up`
                    : $t`Move contributor up`
                  : artistTitle
                    ? $t`Move ${artistTitle} down`
                    : $t`Move contributor down`}
                onclick={() => {
                  void move(credit, direction);
                }}
              >
                <span
                  {...style(direction === -1 ? "icon-lucide--arrow-up" : "icon-lucide--arrow-down")}
                  aria-hidden="true"
                ></span>
              </button>
            {/each}
          {/if}
          <button
            {...style("button-icon-danger")}
            type="button"
            disabled={isRequiredCredit}
            title={isRequiredCredit ? $t`The credits need a primary artist` : undefined}
            aria-label={artistTitle
              ? $t`Remove ${artistTitle} from credits`
              : $t`Remove contributor from credits`}
            onclick={() => {
              removeCredit(credit.key);
            }}
          >
            <span {...style("icon-lucide--trash-2")} aria-hidden="true"></span>
          </button>
        </div>
      </div>
      <div
        {...style(
          "grid grid-cols-[minmax(10rem,1fr)_minmax(8rem,0.8fr)_minmax(8rem,0.8fr)] items-end gap-3 max-editor-split:grid-cols-2",
        )}
      >
        <label {...style("form-field max-editor-split:col-span-full")}>
          <span>{$t`Credited as`}</span>
          <input
            {...style("form-control")}
            maxlength={TEXT_MAX_LENGTH}
            placeholder={artistTitle ?? $t`Same as artist name`}
            bind:value={credit.creditedAs}
          />
        </label>
        <label {...style("form-field")}>
          <span>{$t`Role`}</span>
          <select {...style("form-control")} required bind:value={credit.role}>
            {#each CREDIT_ROLES as role}
              <option value={role}>{$t(creditRoleNames[role])}</option>
            {/each}
          </select>
        </label>
        <label {...style("form-field")}>
          <span>{$t`Role label`}</span>
          <input
            {...style("form-control")}
            maxlength={ROLE_LABEL_MAX_LENGTH}
            placeholder={credit.role === "other"
              ? $t`Strings, vocals…`
              : $t(creditRoleNames[credit.role])}
            bind:value={credit.roleLabel}
          />
        </label>
      </div>
    </div>
  {/each}
  <button
    {...style("button-secondary button-fit")}
    type="button"
    onclick={() => {
      addCredit();
    }}
  >
    <span {...style("icon-lucide--plus")} aria-hidden="true"></span>
    {$t`Add contributor`}
  </button>
</fieldset>
