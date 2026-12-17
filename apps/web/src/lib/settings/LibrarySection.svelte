<script lang="ts">
  import { TRASH_RETENTION_DAYS } from "@streamist/core";
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { formatBytes } from "#lib/format.ts";
  import { useApp } from "#lib/state.svelte.ts";

  import type { AccountUsage } from "./settings.ts";
  import SettingsSection from "./SettingsSection.svelte";

  /** What the library holds on the server; null until it is read. */
  let { usage }: { usage: AccountUsage | null } = $props();

  const app = useApp();
  const bytes = (value: number) => formatBytes(value, app.user?.locale);
  const trashSize = $derived(usage ? bytes(usage.trash.bytes) : "");
  const count = (type: string) => app.formatCount(usage?.entities[type] ?? 0);

  const metrics = $derived([
    { label: $t`Originals`, value: usage ? bytes(usage.sourceBytes) : null },
    { label: $t`Converted`, value: usage ? bytes(usage.variantBytes) : null },
    { label: $t`Albums`, value: usage ? count("album") : null },
    { label: $t`Tracks`, value: usage ? count("track") : null },
    { label: $t`Artists`, value: usage ? count("artist") : null },
    { label: $t`Playlists`, value: usage ? count("playlist") : null },
  ]);
</script>

<SettingsSection
  id="library"
  title={$t`Library`}
  description={$t`What your library holds on the server.`}
>
  <dl {...style("grid px-1 py-5 grid-cols-3 gap-4 settings-card max-sm:grid-cols-2")}>
    {#each metrics as metric (metric.label)}
      <div {...style("grid gap-1.5")}>
        <dt {...style("text-xs text-muted")}>
          {metric.label}
        </dt>
        <dd {...style("text-xl font-bold tabular-nums")}>
          {metric.value ?? $t`Not loaded`}
        </dd>
      </div>
    {/each}
  </dl>
  <div {...style("item-list")}>
    <a {...style("item-row hover:bg-current/5")} href={app.client.href("/trash")}>
      <span {...style("item-row-icon")}>
        <span {...style("icon-lucide--trash-2")}></span>
      </span>
      <span {...style("item-row-content")}>
        <strong>{$t`Trash`}</strong>
        <span {...style("block item-row-description")}>
          {usage
            ? usage.trash.entries === 0
              ? $t`Empty`
              : $plural(usage.trash.entries, {
                  one: `# deletion · ${trashSize}`,
                  other: `# deletions · ${trashSize}`,
                })
            : $t`What you delete stays there for ${TRASH_RETENTION_DAYS} days.`}
        </span>
      </span>
      <span {...style("text-muted button-icon-shape")}>
        <span {...style("icon-lucide--chevron-right")}></span>
      </span>
    </a>
  </div>
</SettingsSection>
