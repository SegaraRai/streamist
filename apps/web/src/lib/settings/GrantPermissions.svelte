<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { grantAreas, grantLevel } from "#lib/oauth/permissions.ts";

  let {
    id,
    scopes,
  }: {
    id: string;
    scopes: readonly string[];
  } = $props();

  const level = $derived(grantLevel(scopes));
  const areas = $derived(grantAreas(scopes));
  const chip = style.ref("chip");
</script>

<!--
  How far an app reaches, in a word and a color: amber for every permission, blue for some,
  gray for reading only. The areas it reaches open over the page, so that rows keep their height.
-->
<div {...style(style.anchorScope([chip]), "relative w-fit")}>
  <button
    {...style(
      chip,
      chip.asAnchor(),
      "inline-flex w-fit px-2 py-0.5 items-center gap-1 text-xs rounded-full border transition-colors",
      {
        full: "text-pending bg-pending/12 border-pending/35 hover:bg-pending/20",
        partial: "text-scoped bg-scoped/12 border-scoped/35 hover:bg-scoped/20",
        read: "text-muted bg-raised border-line hover:text-ink",
      }[level],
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
  </div>
</div>
