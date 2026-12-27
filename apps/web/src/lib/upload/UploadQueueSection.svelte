<script lang="ts">
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";
  import FileKindIcon from "#lib/ui/FileKindIcon.svelte";

  import { uploadStatusLabel } from "./status-label.ts";
  import {
    hiddenCompletedUploadCount,
    hiddenWaitingUploadCount,
    visibleUploadIntents,
  } from "./upload-history.ts";

  const app = useApp();
  const uploads = app.uploads;

  let showAllCompletedUploads = $state(false);
  const progress = $derived(uploads.progress);
  const intents = $derived(uploads.intents);
  const displayedIntents = $derived(visibleUploadIntents(intents, showAllCompletedUploads));
  const hiddenCompletedUploads = $derived(hiddenCompletedUploadCount(intents));
  const hiddenWaitingUploads = $derived(hiddenWaitingUploadCount(intents));
</script>

{#if intents.length}
  <section {...style("mt-15 select-text")}>
    <header {...style("section-heading-row")}>
      <h2>
        {$t`Upload queue`}
      </h2>
    </header>
    <div {...style("border-line border-t")} aria-live="polite">
      {#each displayedIntents as intent}
        {const active = $derived(intent.status === "uploading" || intent.status === "queued")}
        {const percent = $derived(
          Math.round(
            ((progress[intent.id]?.loaded ?? intent.loaded) / Math.max(1, intent.total)) * 100,
          ),
        )}
        <article {...style("upload-item-row")}>
          <span {...style("upload-kind-icon")}>
            <FileKindIcon kind={intent.kind} />
          </span>
          <div {...style("upload-item-copy")}>
            <strong>
              {intent.filename}
            </strong>
            <span {...style("flex max-w-72 justify-between gap-4 upload-item-meta")}>
              {$t(uploadStatusLabel(progress[intent.id]?.phase ?? intent.status))}
              {#if percent < 100}
                <span {...style("tabular-nums")}>{percent}%</span>
              {/if}
            </span>
            {#if intent.status === "uploading"}
              <div
                {...style("overflow-hidden h-0.75 w-full max-w-72 bg-raised rounded", {
                  "before:":
                    "block h-full w-(--progress) bg-accent transition-[width] duration-300",
                  "--progress": `${((progress[intent.id]?.loaded ?? intent.loaded) / Math.max(1, intent.total)) * 100}%`,
                })}
                role="progressbar"
                aria-label={$t`Processing ${intent.filename}`}
                aria-valuemin="0"
                aria-valuemax="100"
                aria-valuenow={Math.round(
                  ((progress[intent.id]?.loaded ?? intent.loaded) / Math.max(1, intent.total)) *
                    100,
                )}
              ></div>
            {/if}
            {#if intent.error}
              <small {...style("text-danger")}>
                {typeof intent.error === "string" ? intent.error : $t(intent.error)}
              </small>
            {/if}
          </div>
          <!-- Keep fixed button slots across state changes so double-clicking Pause lands on Resume
               rather than shifting Remove under the cursor. -->
          {#if intent.status === "completed"}
            <span {...style("size-9 flex-none")}></span>
            <span {...style("size-9 flex-none")}></span>
          {:else}
            {#if active}
              <button
                {...style("button-icon")}
                type="button"
                aria-label={$t`Pause ${intent.filename}`}
                disabled={intent.status !== "uploading" && intent.status !== "queued"}
                onclick={() => {
                  void uploads.pause(intent.id);
                }}
              >
                <span {...style("icon-lucide--pause text-lg")}></span>
              </button>
            {:else}
              <button
                {...style("button-icon")}
                type="button"
                aria-label={$t`Resume ${intent.filename}`}
                onclick={() => {
                  void uploads.resume(intent.id);
                }}
              >
                <span {...style("icon-lucide--play text-lg")}></span>
              </button>
            {/if}
            <button
              {...style("button-icon")}
              type="button"
              aria-label={$t`Restart ${intent.filename}`}
              disabled={active}
              onclick={() => {
                void uploads.restart(intent.id);
              }}
            >
              <span {...style("icon-lucide--rotate-ccw text-lg")}></span>
            </button>
          {/if}
          <button
            {...style("button-icon")}
            type="button"
            aria-label={$t`Remove ${intent.filename}`}
            disabled={!uploads.isRemovable(intent)}
            onclick={() => {
              void uploads.remove(intent.id);
            }}
          >
            <span {...style("icon-lucide--trash-2 text-lg")}></span>
          </button>
        </article>
      {/each}
    </div>
    {#if hiddenWaitingUploads > 0}
      <p {...style("mt-5 text-muted")}>
        {$plural(hiddenWaitingUploads, {
          one: "# more file is waiting",
          other: "# more files are waiting",
        })}
      </p>
    {/if}
    {#if hiddenCompletedUploads > 0 || showAllCompletedUploads}
      <button
        {...style("mt-5 button-secondary")}
        type="button"
        aria-expanded={showAllCompletedUploads}
        onclick={() => {
          showAllCompletedUploads = !showAllCompletedUploads;
        }}
      >
        {showAllCompletedUploads
          ? $t`Hide older completed uploads`
          : $plural(hiddenCompletedUploads, {
              one: "Show # older completed upload",
              other: "Show # older completed uploads",
            })}
      </button>
    {/if}
  </section>
{/if}
