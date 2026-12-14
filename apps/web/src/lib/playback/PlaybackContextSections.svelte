<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { creditRoleNames } from "#lib/library/credits.ts";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();

  const playback = app.player.presentation;
  const sourceTitle = $derived(
    playback.sourceContext?.kind === "library"
      ? $t`Your library`
      : (playback.sourceContext?.title ?? $t`Your library`),
  );
  const outputLabel = $derived(
    playback.outputDevice.id === "default" ? $t`This device` : playback.outputDevice.label,
  );
</script>

<section
  {...style(
    "min-w-0 p-context-section bg-surface/65 rounded-2xl border border-line context-split:min-h-128",
  )}
  aria-labelledby="current-track-context"
>
  <header {...style("mb-5 pb-4 border-line border-b")}>
    <small {...style("text-[0.68rem] text-accent-text font-bold tracking-[0.14em] uppercase")}>
      {$t`About this track`}
    </small>
    <h2 {...style("mt-1 text-xl font-bold")} id="current-track-context">
      {$t`Lyrics`}
    </h2>
  </header>

  <p {...style("min-h-32 text-ink leading-8 whitespace-pre-wrap")}>
    {playback.lyrics ?? $t`Lyrics are not available for this track.`}
  </p>

  <div {...style("mt-7 pt-5 border-line border-t")}>
    <h3 {...style("mb-3 font-semibold")}>
      {$t`Track details`}
    </h3>
    <dl {...style("grid gap-2.5 text-sm select-text")}>
      <div {...style("grid grid-cols-[7rem_minmax(0,1fr)] gap-3")}>
        <dt {...style("text-muted")}>
          {$t`Source`}
        </dt>
        <dd {...style("truncate")}>
          {sourceTitle}
        </dd>
      </div>
      <div {...style("grid grid-cols-[7rem_minmax(0,1fr)] gap-3")}>
        <dt {...style("text-muted")}>
          {$t`Availability`}
        </dt>
        <dd>
          {playback.offline ? $t`Cached on device` : $t`Streaming`}
        </dd>
      </div>
      <div {...style("grid grid-cols-[7rem_minmax(0,1fr)] gap-3")}>
        <dt {...style("text-muted")}>
          {$t`Output device`}
        </dt>
        <dd>
          {outputLabel}
        </dd>
      </div>
    </dl>

    <h3 {...style("mt-6 mb-3 font-semibold")}>
      {$t`Credits`}
    </h3>
    <div {...style("grid gap-2 text-sm select-text")}>
      {#each playback.credits as credit}
        <p {...style("grid grid-cols-[minmax(0,1fr)_auto] gap-3")}>
          <span {...style("truncate")}>
            {credit.artistName}
          </span>
          <span {...style("text-muted")}>
            {credit.roleLabel ?? $t(creditRoleNames[credit.role])}
          </span>
        </p>
      {:else}
        <p {...style("text-muted")}>
          {$t`Credits are not available for this track.`}
        </p>
      {/each}
    </div>
  </div>
</section>
