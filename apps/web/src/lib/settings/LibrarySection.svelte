<script lang="ts">
  import { TRASH_RETENTION_DAYS } from "@streamist/core";
  import { msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { formatMoment, type DateDisplay } from "#lib/dates.ts";
  import { formatBytes } from "#lib/format.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { usePageFeedback } from "#lib/ui/feedback.svelte.ts";
  import { canConvertLocally, convertLocally } from "#platform/client";

  import {
    checkLibrary,
    getUsage,
    reconcileDeletions,
    repairIssueCount,
    repairIssueSummary,
    requestRepair,
    type AccountUsage,
    type RepairReport,
  } from "./settings.ts";
  import SettingsSection from "./SettingsSection.svelte";

  let {
    usage = $bindable(),
    dates,
  }: {
    usage: AccountUsage | null;
    dates: DateDisplay;
  } = $props();

  const app = useApp();
  const client = app.client;
  const feedback = usePageFeedback();

  const bytes = (value: number) => formatBytes(value, app.user?.locale);
  const count = (type: string) => app.formatCount(usage?.entities[type] ?? 0);

  let checking = $state(false);
  let repairing = $state<"cloud" | "local" | null>(null);
  let localAvailable = $state(false);
  let liveReport = $state<RepairReport | null>(null);

  const trashSize = $derived(usage ? bytes(usage.trash.bytes) : "");

  $effect(() => {
    void canConvertLocally().then((available) => {
      localAvailable = available;
    });
  });

  // Poll usage while a repair/backfill job is running on the server or this device.
  $effect(() => {
    if (!usage?.activeRepairJob) {
      return;
    }
    const timer = setInterval(() => {
      getUsage(client).then(
        (next) => {
          const finished = !next.activeRepairJob;
          usage = next;
          if (finished) {
            void app.sync().catch(() => {});
          }
        },
        () => {
          // Try again on the next tick.
        },
      );
    }, 3000);
    return () => {
      clearInterval(timer);
    };
  });

  const metrics = $derived([
    { label: $t`Originals`, value: usage ? bytes(usage.sourceBytes) : null },
    { label: $t`Converted`, value: usage ? bytes(usage.variantBytes) : null },
    { label: $t`Albums`, value: usage ? count("album") : null },
    { label: $t`Tracks`, value: usage ? count("track") : null },
    { label: $t`Artists`, value: usage ? count("artist") : null },
    { label: $t`Playlists`, value: usage ? count("playlist") : null },
  ]);

  const activeRepairJob = $derived(usage?.activeRepairJob ?? null);
  const lastRepair = $derived(usage?.lastRepair ?? null);
  const currentReport = $derived(liveReport ?? lastRepair?.report ?? null);
  const summary = $derived(currentReport ? repairIssueSummary(currentReport) : null);
  const issueCount = $derived(summary?.total ?? 0);
  const mediaWorkCount = $derived(summary ? summary.outdatedImages + summary.outdatedMetadata : 0);
  const lastCheckedText = $derived(lastRepair ? formatMoment(lastRepair.checkedAt, dates) : null);
  const issueDetails = $derived.by(() => {
    if (!summary || summary.total === 0) {
      return "";
    }
    const parts: string[] = [];
    if (summary.referenceIssues > 0) {
      parts.push(
        $plural(summary.referenceIssues, {
          one: "# broken reference",
          other: "# broken references",
        }),
      );
    }
    if (summary.storageIssues > 0) {
      parts.push(
        $plural(summary.storageIssues, {
          one: "# storage file",
          other: "# storage files",
        }),
      );
    }
    if (summary.outdatedImages > 0) {
      parts.push(
        $plural(summary.outdatedImages, {
          one: "# outdated image",
          other: "# outdated images",
        }),
      );
    }
    if (summary.outdatedMetadata > 0) {
      parts.push(
        $plural(summary.outdatedMetadata, {
          one: "# file to backfill",
          other: "# files to backfill",
        }),
      );
    }
    return parts.join(" · ");
  });

  const busy = $derived(!app.online || checking || repairing !== null);

  async function runCheck() {
    checking = true;
    try {
      const report = await checkLibrary(client);
      liveReport = report;
      usage = await getUsage(client).catch(() => usage);
      const issues = repairIssueCount(report);
      feedback.succeed(
        issues === 0 ? msg`Library check found no issues` : msg`Library check finished`,
      );
    } catch {
      feedback.fail();
    } finally {
      checking = false;
    }
  }

  async function runRepair(mode: "cloud" | "local") {
    repairing = mode;
    try {
      const report = await requestRepair(client, {
        transcode: mode,
      });
      liveReport = null;
      await reconcileDeletions(client).catch(() => {});
      if (mode === "local") {
        for (const jobId of report.localRepairJobIds) {
          await convertLocally(client, jobId, []);
        }
      }
      usage = await getUsage(client).catch(() => usage);
      await app.sync().catch(() => {});
      const queuedWork =
        report.queuedImageRefreshes + report.queuedMetadataBackfills + report.requeuedJobs > 0;
      feedback.succeed(
        mode === "local" && report.localRepairJobIds.length > 0
          ? msg`Repair started on this computer`
          : queuedWork
            ? msg`Library repair started`
            : msg`Library repair finished`,
      );
    } catch {
      feedback.fail();
    } finally {
      repairing = null;
    }
  }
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
        <strong>
          {$t`Trash`}
        </strong>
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
    {#if app.canManageLibrary}
      <div {...style("item-row")}>
        <span {...style("item-row-icon")}>
          <span {...style("icon-lucide--shield-check")}></span>
        </span>
        <div {...style("item-row-content")}>
          <strong>
            {$t`Library check`}
          </strong>
          <p {...style("tabular-nums item-row-description")}>
            {#if activeRepairJob}
              {const doneCount = $derived(
                app.formatCount(activeRepairJob.completedItems + activeRepairJob.failedItems),
              )}
              {$plural(activeRepairJob.totalItems, {
                one: `Repairing… ${doneCount} of # item done`,
                other: `Repairing… ${doneCount} of # items done`,
              })}
            {:else if lastCheckedText}
              {#if issueCount === 0}
                {$t`Last checked ${lastCheckedText} · No issues found`}
              {:else}
                {$t`Last checked ${lastCheckedText} · ${issueDetails}`}
              {/if}
            {:else if issueCount > 0}
              {issueDetails}
            {:else}
              {$t`Looks for broken links, unused files, and outdated metadata.`}
            {/if}
          </p>
        </div>
        <div {...style("item-row-actions")}>
          {#if currentReport && issueCount > 0}
            {#if localAvailable && mediaWorkCount > 0}
              <button
                {...style("button-icon")}
                type="button"
                aria-label={$t`Repair on this computer`}
                disabled={busy || !!activeRepairJob}
                onclick={() => {
                  void runRepair("local");
                }}
              >
                <span {...style("icon-lucide--laptop")}></span>
              </button>
            {/if}
            <button
              {...style("button-icon")}
              type="button"
              aria-label={$t`Repair library`}
              disabled={busy || !!activeRepairJob}
              onclick={() => {
                void runRepair("cloud");
              }}
            >
              <span {...style("icon-lucide--wrench")}></span>
            </button>
          {/if}
          <button
            {...style("button-icon")}
            type="button"
            aria-label={$t`Check library`}
            disabled={busy || !!activeRepairJob}
            onclick={() => {
              void runCheck();
            }}
          >
            <span {...style("icon-lucide--refresh-cw")}></span>
          </button>
        </div>
      </div>
    {/if}
  </div>
</SettingsSection>
