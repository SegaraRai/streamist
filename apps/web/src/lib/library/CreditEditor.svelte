<script lang="ts">
  import { CREDIT_ROLES, defaultLeadingJoin, isPerformingCredit } from "@streamist/core/library";
  import {
    LEADING_JOIN_MAX_LENGTH,
    ROLE_LABEL_MAX_LENGTH,
    TEXT_MAX_LENGTH,
  } from "@streamist/core/text";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { errorMessage } from "#lib/i18n.ts";
  import { creditRoleNames } from "#lib/library/credit-role-names.ts";
  import type { CreditDraft } from "#lib/library/credits.ts";
  import { collectionKeywords } from "#lib/search/keywords.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Combobox from "#lib/ui/Combobox.svelte";

  const app = useApp();

  let {
    credits = $bindable(),
    id,
  }: {
    credits: CreditDraft[];
    id: string;
  } = $props();

  let nextKey = 0;

  // Populate artist options from library collections, matching the album editor.
  const artistOptions = $derived(
    app.library.collections
      .filter((collection) => collection.kind === "artist")
      .map((artist) => ({
        id: artist.id,
        label: artist.title,
        keywords: collectionKeywords(artist),
      })),
  );

  /*
   * Maps each credit to the preceding credit it joins after: performing credits follow the
   * previous performer ("A & B feat. C"), while non-performing credits follow the previous
   * credit with the same role ("Composer: A & B").
   */
  const previousCredits = $derived(
    new Map(
      credits.flatMap((credit, index) => {
        const previous = credits
          .slice(0, index)
          .findLast((other) =>
            isPerformingCredit(credit) ? isPerformingCredit(other) : other.role === credit.role,
          );
        return previous ? [[credit.key, previous] as const] : [];
      }),
    ),
  );

  /** Creates a new artist with `name` and assigns it to `credit`. */
  async function createArtist(credit: CreditDraft, name: string) {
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
  {#each credits as credit (credit.key)}
    {const artistTitle = $derived(
      app.library.artists().find((artist) => artist.id === credit.artistId)?.title,
    )}
    {const isRequiredCredit = $derived(
      credit.role === "primary" && credits.filter(({ role }) => role === "primary").length === 1,
    )}
    {const previousCredit = $derived(previousCredits.get(credit.key))}
    {const showSeparator = $derived(Boolean(previousCredit))}
    <div {...style("grid p-3 gap-2.5 bg-raised/50 rounded-ui-sm border border-line/70")}>
      <div
        {...style(
          "grid grid-cols-[6rem_minmax(0,1fr)_2.5rem] items-end gap-3 max-editor-split:grid-cols-[minmax(0,1fr)_2.5rem]",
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
              placeholder={previousCredit && isPerformingCredit(credit)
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
        <button
          {...style("mb-px button-icon-danger")}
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
