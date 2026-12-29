<script lang="ts" module>
  /** Default number of placeholder rows rendered when the total count is unknown. */
  const ROWS = 8;
</script>

<script lang="ts">
  import type { Collection } from "@streamist/client";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import TrackList from "./TrackList.svelte";

  /** Skeleton placeholder for a collection page before its metadata loads. */
  let {
    kind,
  }: {
    kind: Collection["kind"];
  } = $props();
</script>

<div {...style("page-container")} aria-busy="true">
  <span {...style("sr-only")} role="status">
    {$t`Loading…`}
  </span>
  <div
    {...style("flex mb-9 items-center gap-hero-gap max-split:grid max-split:justify-items-center")}
  >
    <span
      {...style(
        "block size-[min(18rem,40vw)] flex-none bg-raised artwork-shape max-split:size-[min(16rem,64vw)]",
      )}
      data-kind={kind}
    ></span>
    <div {...style("grid w-full min-w-0 gap-5 max-split:justify-items-center")}>
      <span {...style("h-10 w-2/3 bg-raised rounded-full")}></span>
      <span {...style("h-4 w-1/3 bg-raised rounded-full")}></span>
      <span {...style("mt-2 h-10 w-28 bg-raised rounded-ui-sm")}></span>
    </div>
  </div>
  <TrackList tracks={Array.from({ length: ROWS }, () => undefined)} showAlbum={kind === "artist"} />
</div>
