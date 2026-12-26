<script lang="ts">
  import { DEFAULT_LOCALE } from "@streamist/core/locale";
  import { t } from "lingui-for-svelte/macro";
  import { style, type StyleProps } from "stillwind/svelte";

  import { collectionPath } from "#lib/library/collection-ref.ts";
  import { creditRoleNames } from "#lib/library/credit-role-names.ts";
  import { formatSourceAudioInfo } from "#lib/library/source-info.ts";
  import { useApp } from "#lib/state.svelte.ts";

  let {
    view,
    class: className,
    style: inline,
  }: StyleProps & {
    /** Which part to show: who made the track, or the file it comes from. */
    view: "credits" | "file";
  } = $props();

  const app = useApp();
  const playback = app.player.presentation;
  const bytes = $derived(
    new Intl.NumberFormat(app.user?.locale ?? DEFAULT_LOCALE, {
      style: "unit",
      unit: "byte",
      unitDisplay: "long",
    }),
  );
</script>

<div {...style("grid gap-4 text-left", style.forward({ class: className, style: inline ?? null }))}>
  {#if view === "credits"}
    {#if playback.credits.length}
      <dl {...style("grid gap-5")}>
        {#each playback.credits as credit}
          <div>
            <dd {...style("text-[0.85em] text-muted")}>
              {credit.roleLabel ?? $t(creditRoleNames[credit.role])}
            </dd>
            <dt {...style("text-[1.25em] font-semibold wrap-break-word")}>
              <a
                {...style("link")}
                href={app.client.href(collectionPath({ kind: "artist", id: credit.artistId }))}
              >
                {credit.creditedAs ?? credit.artistName}
              </a>
            </dt>
          </div>
        {/each}
      </dl>
    {:else}
      <p {...style("text-muted")}>
        {$t`No credits for this track.`}
      </p>
    {/if}
  {:else if playback.current?.sourceFile}
    {const file = $derived(playback.current.sourceFile)}
    <div>
      <p {...style("text-lg font-semibold wrap-break-word select-text")}>
        {file.filename}
      </p>
      <p {...style("flex mt-1 flex-wrap gap-x-4 text-muted tabular-nums")}>
        <span>{file.mediaType}</span>
        <span>{bytes.format(file.byteSize)}</span>
      </p>
      {#if file.audio}
        <p {...style("mt-1 text-muted tabular-nums")}>
          {formatSourceAudioInfo(file.audio)}
        </p>
      {/if}
    </div>
    {#if file.cueSheet}
      <div>
        <p {...style("text-sm text-muted")}>
          {$t`CUE sheet`}
        </p>
        <p {...style("font-semibold wrap-break-word select-text")}>
          {file.cueSheet.filename}
        </p>
      </div>
    {/if}
  {:else}
    <p {...style("text-muted")}>
      {$t`Original file unavailable`}
    </p>
  {/if}
</div>
