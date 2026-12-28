<script lang="ts">
  import type { PlaySummary } from "@streamist/core/playback";
  import { Trans, msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount, untrack } from "svelte";

  import { ApiRequestError } from "#lib/api.ts";
  import { formatMoment, type DateDisplay } from "#lib/dates.ts";
  import ArtistLine from "#lib/library/ArtistLine.svelte";
  import { collectionLink } from "#lib/library/collection-ref.ts";
  import { formatDuration } from "#lib/library/duration.ts";
  import { useTracks } from "#lib/library/watch-library.svelte.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import BrowserLink from "#lib/ui/BrowserLink.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { PageFeedback, setPageFeedback } from "#lib/ui/feedback.svelte.ts";
  import FeedbackBanner from "#lib/ui/FeedbackBanner.svelte";
  import ListPlaceholder from "#lib/ui/ListPlaceholder.svelte";
  import { platform } from "#platform/client";

  import { getHistoryOverview } from "./history.remote.ts";
  import { getPlays, purgePlays } from "./history.ts";

  const HOUR = 60 * 60_000;

  const PERIODS = {
    hour: {
      duration: HOUR,
      label: msg`Last hour`,
    },
    day: {
      duration: 24 * HOUR,
      label: msg`Last 24 hours`,
    },
    week: {
      duration: 7 * 24 * HOUR,
      label: msg`Last 7 days`,
    },
    all: {
      duration: Infinity,
      label: msg`Everything`,
    },
  } as const;

  type Period = keyof typeof PERIODS;

  let {
    dates,
  }: {
    dates: DateDisplay;
  } = $props();

  const app = useApp();
  const client = app.client;
  // OAuth tokens cannot purge playback history, so native apps link to the web UI for deletion.
  const nativeClient = platform === "native";

  // Context must be set before the component awaits anything.
  const feedback = setPageFeedback(new PageFeedback());

  // Initial SSR render uses the first page fetched by the remote query.
  const overview = $derived(await getHistoryOverview());

  let plays = $state.raw<PlaySummary[] | null>(untrack(() => overview?.plays ?? null));
  const trackOf = useTracks(app.library, () => (plays ?? []).map(({ trackId }) => trackId));
  let nextCursor = $state<string | null>(untrack(() => overview?.nextCursor ?? null));
  let failed = $state(false);
  /** True when the native app's token lacks the `history:read` scope (signed in before it existed). */
  let forbidden = $state(false);
  let loadingMore = $state(false);

  let purgeDialog = $state<HTMLDialogElement>();
  /** Single play entry targeted for deletion, or null to erase a time range. */
  let purging = $state<PlaySummary | null>(null);
  let period = $state<Period>("hour");

  async function load() {
    try {
      const page = await getPlays(client);
      plays = page.plays;
      nextCursor = page.nextCursor;
      failed = false;
    } catch (error) {
      failed = true;
      forbidden = error instanceof ApiRequestError && error.status === 403;
    }
  }

  async function loadMore() {
    loadingMore = true;
    try {
      const page = await getPlays(client, nextCursor);
      plays = [...(plays ?? []), ...page.plays];
      nextCursor = page.nextCursor;
    } catch {
      feedback.fail();
    } finally {
      loadingMore = false;
    }
  }

  onMount(() => {
    // Flush pending local plays to the server before refreshing the history list.
    void app.player.sendHistory().then(load);
  });

  async function purge() {
    const play = purging;
    await feedback.run(
      async () => {
        if (play) {
          await purgePlays(client, {
            playId: play.playId,
          });
        } else {
          const since = Date.now() - PERIODS[period].duration;
          await purgePlays(client, {
            since: since > 0 ? since : null,
          });
        }
        await load();
      },
      play ? msg`Erased “${play.trackTitle}” from the history` : msg`Erased the playback history`,
    );
  }
</script>

<PageIntro
  title={$t`Playback history`}
  description={$t`Everything you've played, on any of your devices.`}
>
  {#snippet actions()}
    {#if !plays?.length}
      <!-- Nothing to erase. -->
    {:else if nativeClient}
      <BrowserLink path="/history">
        {$t`Erase in browser`}
      </BrowserLink>
    {:else}
      <button
        {...style("flex-none button-danger button-fit max-split:self-start")}
        type="button"
        onclick={() => {
          purging = null;
          purgeDialog?.showModal();
        }}
      >
        <span {...style("icon-lucide--trash-2 flex-none")}></span>
        {$t`Erase history`}
      </button>
    {/if}
  {/snippet}
</PageIntro>
<FeedbackBanner />
<section {...style("mb-10 select-text")}>
  <div {...style("item-list")}>
    {#if plays}
      {#each plays as play (play.playId)}
        {const track = $derived(trackOf(play.trackId))}
        {const albumId = $derived(track?.albumId)}
        <div {...style("item-row")}>
          <span {...style("item-row-icon")}>
            <span {...style("icon-lucide--disc-3")}></span>
          </span>
          <div {...style("item-row-body")}>
            <div {...style("item-row-content")}>
              <strong>
                {#if albumId}
                  <a
                    {...style("actionable:afvh:underline")}
                    {...collectionLink(client, { kind: "album", id: albumId })}
                  >
                    {play.trackTitle}
                  </a>
                {:else}
                  {play.trackTitle}
                {/if}
              </strong>
              <p {...style("item-row-description")}>
                <!-- A track still in the library shows its current artists, whom the links lead to. -->
                <ArtistLine
                  text={track?.artist ?? play.artistName}
                  credits={track?.credits}
                  artistId={track?.primaryArtistId}
                />
              </p>
            </div>
            <div {...style("tabular-nums item-row-aside")}>
              <span>
                {formatMoment(new Date(play.startedAt).toISOString(), dates)}
              </span>
              <span>
                {$t`${formatDuration(play.listenedMs / 1000)} of ${formatDuration(play.durationMs / 1000)}`}
              </span>
            </div>
          </div>
          {#if !nativeClient}
            <div {...style("item-row-actions")}>
              <button
                {...style("button-icon-danger")}
                type="button"
                aria-label={$t`Erase ${play.trackTitle} from the history`}
                onclick={() => {
                  purging = play;
                  purgeDialog?.showModal();
                }}
              >
                <span {...style("icon-lucide--trash-2")}></span>
              </button>
            </div>
          {/if}
        </div>
      {:else}
        <p {...style("item-list-empty")}>
          {$t`No playback history yet.`}
        </p>
      {/each}
    {:else if forbidden}
      <p {...style("item-list-empty")}>
        {$t`Sign out of the app and in again to see the history here.`}
      </p>
    {:else}
      <ListPlaceholder {failed} />
    {/if}
  </div>
  {#if nextCursor}
    <button
      {...style("mt-4 button-secondary button-fit")}
      type="button"
      disabled={loadingMore}
      onclick={() => {
        void loadMore();
      }}
    >
      {$t`Show more`}
    </button>
  {/if}
</section>

<ConfirmDialog
  bind:element={purgeDialog}
  labelledby="purge-history-title"
  title={purging ? $t`Erase from the history?` : $t`Erase the playback history?`}
  confirmLabel={$t`Erase`}
  danger
  onconfirm={purge}
>
  {#snippet message()}
    {#if purging}
      <Trans>
        This play of “<strong>{purging.trackTitle}</strong>” will be erased. This cannot be undone.
      </Trans>
    {:else}
      <span {...style("grid gap-4")}>
        <span>
          {$t`Erases your playback history for this period, on all your devices. This cannot be undone. Other profiles keep theirs.`}
        </span>
        <select {...style("form-control")} aria-label={$t`Period to erase`} bind:value={period}>
          {#each Object.entries(PERIODS) as [period, { label }]}
            <option value={period}>{$t(label)}</option>
          {/each}
        </select>
      </span>
    {/if}
  {/snippet}
</ConfirmDialog>
