<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { grantAreas, grantLevel } from "#lib/oauth/permissions.ts";

  let {
    id,
    scopes,
    onedit,
  }: {
    id: string;
    scopes: readonly string[];
    /** Opens the choice of permissions; absent where they cannot be changed. */
    onedit?: (() => void) | undefined;
  } = $props();

  const level = $derived(grantLevel(scopes));
  const areas = $derived(grantAreas(scopes));

  const chip = style.ref("chip");
  const grant = style.ref("grant");
</script>

<!--
  How far an app reaches, in a word and a color: the warning color for every permission, the info color for some,
  gray for reading only. The areas it reaches open over the page, so that rows keep their height.
-->
<div {...style(grant, style.anchorScope([chip]), "relative w-fit")}>
  <button
    {...style(
      chip,
      chip.asAnchor(),
      "transition-colors cursor-pointer chip hover:brightness-125",
      {
        full: "chip-warning",
        partial: "chip-info",
        read: "hover:text-ink",
      }[level],
      // The open list keeps the chip it belongs to marked.
      {
        [grant("has-[>[popover]:popover-open]")]:
          level === "read" ? "text-ink brightness-125" : "brightness-125",
      },
    )}
    type="button"
    popovertarget={id}
    aria-label={$t`Permissions`}
  >
    {level === "full"
      ? $t`Full access`
      : level === "read"
        ? $t`Read only`
        : areas.map(({ label }) => $t(label)).join($t`, `)}
    <span {...style("icon-lucide--chevron-down")} aria-hidden="true"></span>
  </button>
  <div
    {...style(
      chip.positionAnchor(),
      "fixed inset-auto z-30 my-1.5 w-max max-w-[min(22rem,calc(100vw-1rem))] p-3 text-sm text-ink bg-raised rounded-ui-md border border-line shadow-soft",
      "[position-area:block-end_span-inline-end] [position-try-fallbacks:flip-block,flip-inline] not-[:popover-open]:hidden backdrop:bg-transparent",
    )}
    {id}
    popover="auto"
  >
    <dl
      {...style("grid grid-cols-[auto_auto_1fr] items-center gap-x-2.5 gap-y-2")}
      aria-label={$t`Permissions`}
    >
      {#each areas as area (area.id)}
        <span
          {...style(
            "text-muted",
            {
              library: "icon-lucide--library-big",
              playback: "icon-lucide--play",
              members: "icon-lucide--users",
              signins: "icon-lucide--key-round",
              account: "icon-lucide--user-round",
            }[area.id],
          )}
          aria-hidden="true"
        ></span>
        <dt {...style("font-medium")}>
          {$t(area.label)}
        </dt>
        <dd {...style("pl-3 text-muted")}>
          {area.abilities.map((ability) => $t(ability)).join($t`, `)}
        </dd>
      {/each}
    </dl>
    {#if onedit}
      <button
        {...style("mt-3 button-secondary button-full")}
        type="button"
        popovertarget={id}
        popovertargetaction="hide"
        onclick={onedit}
      >
        {$t`Change permissions`}
      </button>
    {/if}
  </div>
</div>
