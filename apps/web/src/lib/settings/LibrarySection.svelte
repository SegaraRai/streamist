<script lang="ts">
  import { TRASH_RETENTION_DAYS } from "@streamist/core/maintenance";
  import { msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { formatMoment, type DateDisplay } from "#lib/dates.ts";
  import { formatBytes } from "#lib/format.ts";
  import { useKept } from "#lib/loading/answers.svelte.ts";
  import { isReading, shown } from "#lib/loading/load.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { usePageFeedback } from "#lib/ui/feedback.svelte.ts";
  import { menuPopover } from "#lib/ui/popover.ts";
  import { canConvertLocally, convertLocally } from "#platform/client";

  import { usageOf } from "./account-answers.ts";
  import {
    checkLibrary,
    reconcileDeletions,
    repairIssueCount,
    repairIssueSummary,
    requestRepair,
    type RepairReport,
  } from "./settings.ts";
  import SettingsSection from "./SettingsSection.svelte";

  let {
    dates,
  }: {
    dates: DateDisplay;
  } = $props();

  const feedback = usePageFeedback();

  const app = useApp();
  const client = app.client;

  const answer = usageOf(app);
  const kept = useKept(() => answer);
  const usage = $derived(shown(kept.state));

  $effect(() => {
    if (kept.state.status === "failed") {
      feedback.fail();
    }
  });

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
  const underRepair = $derived(Boolean(usage?.activeRepairJob));
  $effect(() => {
    if (!underRepair) {
      return;
    }
    const timer = setInterval(() => {
      // One that takes longer than this is not started over.
      if (isReading(answer.state)) {
        return;
      }
      void answer.load().then(() => {
        if (!shown(answer.state)?.activeRepairJob) {
          void app.sync().catch(() => {});
        }
      });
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
    if (summary.unattachedFiles > 0) {
      parts.push(
        $plural(summary.unattachedFiles, {
          one: "# file to attach to its album",
          other: "# files to attach to their albums",
        }),
      );
    }
    if (summary.unusedArtists > 0) {
      parts.push(
        $plural(summary.unusedArtists, {
          one: "# unused artist",
          other: "# unused artists",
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
  const canRepairLocally = $derived(localAvailable && mediaWorkCount > 0);

  async function runCheck() {
    checking = true;
    try {
      const report = await checkLibrary(client);
      liveReport = report;
      await answer.load();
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
      await answer.load();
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

  const repairGroup = style.ref("repair-group");
  const repairAnchor = style.ref("repair-anchor");

  // Base style passed separately so per-item alignment overrides take precedence.
  const menuItem = style("action-menu-item");
</script>

<SettingsSection
  id="library"
  title={$t`Library`}
  description={$t`Your library contents and storage on the server.`}
>
  <dl {...style("grid px-1 py-5 grid-cols-3 gap-4 settings-card max-split:grid-cols-2")}>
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
  <div {...style("overflow-hidden border-line border-b")}>
    <a {...style("item-row hover:bg-current/5")} href={app.client.href("/history")}>
      <span {...style("item-row-icon")}>
        <span {...style("icon-lucide--history")}></span>
      </span>
      <span {...style("item-row-content")}>
        <strong>
          {$t`Playback history`}
        </strong>
        <span {...style("block item-row-description")}>
          {$t`What you played on all your devices. See it or erase it.`}
        </span>
      </span>
      <span {...style("text-muted button-icon-shape")}>
        <span {...style("icon-lucide--chevron-right")}></span>
      </span>
    </a>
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
            : $t`Deleted items stay in the trash for ${TRASH_RETENTION_DAYS} days.`}
        </span>
      </span>
      <span {...style("text-muted button-icon-shape")}>
        <span {...style("icon-lucide--chevron-right")}></span>
      </span>
    </a>
    {#if app.canManageLibrary}
      <div {...style("item-row")}>
        <span {...style("item-row-icon")}>
          <span {...style("icon-lucide--search-check")}></span>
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
        <div
          {...style(
            "flex flex-none flex-wrap items-center gap-2 max-split:mt-1 max-split:pl-10.5 max-split:basis-full max-split:flex-row-reverse max-split:justify-end",
          )}
        >
          {#if currentReport && issueCount > 0}
            {#if canRepairLocally}
              <div
                {...style(repairGroup, style.anchorScope([repairAnchor]), "relative inline-flex")}
              >
                <button
                  {...style(
                    repairAnchor,
                    repairAnchor.asAnchor(),
                    "[--button-gap:1rem] button-secondary button-fit",
                    {
                      [repairGroup("has-[>[popover]:popover-open]")]: "bg-hover",
                    },
                  )}
                  type="button"
                  popovertarget="library-repair-menu"
                  disabled={busy || !!activeRepairJob}
                >
                  {$t`Repair`}
                  <span
                    {...style("icon-lucide--chevron-down text-muted")}
                    aria-hidden="true"
                  ></span>
                </button>
                <div
                  {@attach menuPopover}
                  {...style(
                    repairAnchor.positionAnchor(),
                    "fixed inset-auto z-30 grid my-1.5 w-max max-w-[min(20rem,calc(100vw-1rem))] p-1.5 text-ink bg-raised rounded-ui-md border border-line shadow-soft",
                    "action-menu-flip not-[:popover-open]:hidden backdrop:bg-transparent",
                    "[position-area:block-end_span-inline-start] max-split:[position-area:block-end_span-inline-end]",
                  )}
                  id="library-repair-menu"
                  popover="auto"
                  aria-label={$t`Choose where to repair`}
                >
                  <button
                    {...style(menuItem, "items-start")}
                    type="button"
                    onclick={() => {
                      void runRepair("cloud");
                    }}
                  >
                    <span {...style("grid h-5 w-4 flex-none place-items-center text-muted")}>
                      <span {...style("icon-lucide--server")} aria-hidden="true"></span>
                    </span>
                    <span {...style("grid gap-0.5")}>
                      <span {...style("font-medium")}>
                        {$t`Repair on server`}
                      </span>
                      <span {...style("text-xs text-muted")}>
                        {$t`Uses the server to refresh images and metadata.`}
                      </span>
                    </span>
                  </button>
                  <button
                    {...style(menuItem, "items-start")}
                    type="button"
                    onclick={() => {
                      void runRepair("local");
                    }}
                  >
                    <span {...style("grid h-5 w-4 flex-none place-items-center text-muted")}>
                      <span {...style("icon-lucide--laptop")} aria-hidden="true"></span>
                    </span>
                    <span {...style("grid gap-0.5")}>
                      <span {...style("font-medium")}>
                        {$t`Repair on this computer`}
                      </span>
                      <span {...style("text-xs text-muted")}>
                        {$t`Uses this computer instead of the server's resources.`}
                      </span>
                    </span>
                  </button>
                </div>
              </div>
            {:else}
              <button
                {...style("button-secondary button-fit")}
                type="button"
                disabled={busy || !!activeRepairJob}
                onclick={() => {
                  void runRepair("cloud");
                }}
              >
                {$t`Repair`}
              </button>
            {/if}
          {/if}
          <button
            {...style("button-secondary button-fit")}
            type="button"
            disabled={busy || !!activeRepairJob}
            onclick={() => {
              void runCheck();
            }}
          >
            {$t`Check`}
          </button>
        </div>
      </div>
    {/if}
  </div>
</SettingsSection>
