<script lang="ts" module>
  import type { SourceImageInfo } from "@streamist/core/library";

  /** Image data required by the viewer: encoded renditions and optional original file info. */
  export interface ViewerImage {
    id: string;
    name: string;
    /** Encoded renditions and the dimensions of the source image. */
    preview: {
      sources: readonly {
        src: string;
        width: number;
        height: number;
      }[];
      width: number;
      height: number;
    };
    /** Low-resolution placeholder hash displayed while the image loads. */
    placeholder?: string | null | undefined;
    /** Download path for the original file, if still stored. */
    downloadPath?: string | null;
    sourceInfo?: SourceImageInfo | null | undefined;
    /** Metadata for the uploaded source file. */
    sourceFile?:
      | {
          filename: string;
          byteSize: number;
        }
      | null
      | undefined;
  }
</script>

<script lang="ts">
  import { resolveMediaUrl } from "@streamist/client/media";
  import { largestArtworkSource } from "@streamist/core/library";
  import { DEFAULT_LOCALE } from "@streamist/core/locale";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import {
    fittedView,
    isFitted,
    isViewableFormat,
    zoomAt,
    clampOffset,
    type Point,
    type Size,
    type View,
  } from "#lib/images/image-viewer.ts";
  import { formatSourceImageInfo } from "#lib/library/source-info.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { placeholderBackdrop } from "#lib/theme/placeholder-hash.ts";
  import WindowButtons from "#platform/WindowButtons.svelte";

  const app = useApp();

  let {
    images,
    manageHref,
    index = $bindable(-1),
  }: {
    images: readonly ViewerImage[];
    /** Link to the image management page when the viewer is opened from another view. */
    manageHref?: string | undefined;
    /** Index of the currently displayed image, or -1 when closed. */
    index?: number;
  } = $props();

  const bytes = $derived(
    new Intl.NumberFormat(app.user?.locale ?? DEFAULT_LOCALE, {
      style: "unit",
      unit: "byte",
      unitDisplay: "long",
    }),
  );

  const image = $derived(images[index]);
  const encoded = $derived(image ? largestArtworkSource(image.preview.sources) : undefined);
  // Load the original file only if the browser can decode it and it has higher resolution than the encoded rendition.
  const originalWanted = $derived(
    Boolean(
      image?.downloadPath &&
      isViewableFormat(image.sourceInfo?.format) &&
      (image.sourceInfo?.width ?? 0) > (encoded?.width ?? 0),
    ),
  );
  /** Full natural dimensions of the image, used as the baseline for all zoom scales. */
  const natural = $derived<Size>(
    image
      ? {
          width: image.sourceInfo?.width ?? image.preview.width,
          height: image.sourceInfo?.height ?? image.preview.height,
        }
      : {
          width: 1,
          height: 1,
        },
  );

  let dialog = $state<HTMLDialogElement>();
  let stageElement = $state<HTMLDivElement>();
  let stage = $state<Size>({
    width: 1,
    height: 1,
  });
  let view = $state<View>({
    scale: 1,
    offset: {
      x: 0,
      y: 0,
    },
  });
  /** Loaded original image URL paired with its image ID. */
  let original = $state.raw<{ id: string; src: string } | null>(null);
  /** ID of the image that has finished loading any rendition, so its placeholder can be hidden. */
  let loadedId = $state<string | null>(null);
  let originalState = $state<"idle" | "loading" | "shown" | "failed">("idle");
  let dragging = $state(false);
  // Pending initial fit until the stage container has been measured.
  let needsFit = $state(true);

  let loadToken = 0;

  /**
   * Stage dimensions minus a padding margin so fitted images do not touch the edges.
   * Omit horizontal margin on narrow phone viewports.
   */
  const fitArea = $derived<Size>({
    width: Math.max(1, stage.width - (stage.width < 640 ? 0 : 48)),
    height: Math.max(1, stage.height - 48),
  });

  // Measure the stage once the dialog is open and laid out.
  $effect(() => {
    const element = stageElement;
    if (!element) {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (element.clientWidth > 0 && element.clientHeight > 0) {
        resized();
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  });

  $effect(() => {
    if (needsFit && image && stage.width > 1 && stage.height > 1) {
      needsFit = false;
      view = fittedView(natural, fitArea);
    }
  });

  const shownSrc = $derived(
    original && original.id === image?.id
      ? original.src
      : encoded
        ? resolveMediaUrl(encoded.src, "image")
        : undefined,
  );
  const showingOriginal = $derived(originalState === "shown");
  const percent = $derived(Math.round(view.scale * 100));

  $effect(() => {
    if (index >= 0 && dialog && !dialog.open) {
      dialog.showModal();
    }
  });

  // Reset to fitted view with the encoded rendition on image change, then fetch the original in the background.
  $effect(() => {
    const current = image;
    const wanted = originalWanted;
    const token = ++loadToken;
    original = null;
    loadedId = null;
    originalState = "idle";
    needsFit = true;
    if (!current?.downloadPath || !wanted) {
      return;
    }
    originalState = "loading";
    void (async () => {
      try {
        // The media path is stable, unlike a signed download link, so the browser can cache the file.
        const src = resolveMediaUrl(current.downloadPath!, "image");
        const loader = new Image();
        loader.src = src;
        await loader.decode();
        if (token === loadToken) {
          original = {
            id: current.id,
            src,
          };
          originalState = "shown";
        }
      } catch {
        if (token === loadToken) {
          originalState = "failed";
        }
      }
    })();
  });

  function measure() {
    if (stageElement) {
      stage = {
        width: stageElement.clientWidth,
        height: stageElement.clientHeight,
      };
    }
  }

  function resized() {
    const wasFitted = isFitted(natural, fitArea, view);
    measure();
    if (needsFit) {
      return;
    }
    view = wasFitted
      ? fittedView(natural, fitArea)
      : {
          ...view,
          offset: clampOffset(natural, stage, view.scale, view.offset),
        };
  }

  /** Converts viewport coordinates to a point relative to the stage center. */
  function focusOf(clientX: number, clientY: number): Point {
    const bounds = stageElement!.getBoundingClientRect();
    return {
      x: clientX - bounds.left - bounds.width / 2,
      y: clientY - bounds.top - bounds.height / 2,
    };
  }

  function zoomTo(scale: number, focus: Point = { x: 0, y: 0 }) {
    view = zoomAt(natural, stage, view, scale, focus);
  }

  function zoomBy(factor: number, focus?: Point) {
    zoomTo(view.scale * factor, focus);
  }

  function fit() {
    view = fittedView(natural, fitArea);
  }

  function actualSize(focus?: Point) {
    zoomTo(1, focus);
  }

  /** Toggles between fitted view and 100% scale (or 200% for small images). */
  function toggleZoom(focus: Point) {
    if (!isFitted(natural, fitArea, view)) {
      fit();
    } else if (view.scale < 1) {
      actualSize(focus);
    } else {
      zoomTo(view.scale * 2, focus);
    }
  }

  function panBy(x: number, y: number) {
    view = {
      ...view,
      offset: clampOffset(natural, stage, view.scale, {
        x: view.offset.x + x,
        y: view.offset.y + y,
      }),
    };
  }

  function go(step: number) {
    if (images.length > 1) {
      index = (index + step + images.length) % images.length;
    }
  }

  function close() {
    dialog?.close();
  }

  // Single-pointer drag pans the image; two-pointer pinch zooms it.
  const pointers = new Map<number, Point>();
  let pinch: { distance: number; scale: number } | null = null;

  function pinchDistance() {
    const [first, second] = [...pointers.values()];
    return first && second ? Math.hypot(first.x - second.x, first.y - second.y) : 0;
  }

  function pointerDown(event: PointerEvent) {
    if (event.button !== 0) {
      return;
    }
    stageElement?.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    dragging = true;
    if (pointers.size === 2) {
      pinch = {
        distance: pinchDistance(),
        scale: view.scale,
      };
    }
  }

  function pointerMove(event: PointerEvent) {
    const last = pointers.get(event.pointerId);
    if (!last) {
      return;
    }
    const current = { x: event.clientX, y: event.clientY };
    pointers.set(event.pointerId, current);
    if (pinch && pointers.size === 2) {
      const [first, second] = [...pointers.values()];
      const focus = focusOf((first!.x + second!.x) / 2, (first!.y + second!.y) / 2);
      zoomTo((pinch.scale * pinchDistance()) / Math.max(1, pinch.distance), focus);
    } else if (pointers.size === 1) {
      panBy(current.x - last.x, current.y - last.y);
    }
  }

  function pointerUp(event: PointerEvent) {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) {
      pinch = null;
    }
    dragging = pointers.size > 0;
  }

  function keyDown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const step = event.shiftKey ? 200 : 60;
    // Left/Right arrows pan when the image overflows horizontally, otherwise navigate to adjacent images.
    const pansAcross = natural.width * view.scale > stage.width + 0.5;
    const handlers: Record<string, () => void> = {
      "+": () => zoomBy(1.25),
      "=": () => zoomBy(1.25),
      "-": () => zoomBy(1 / 1.25),
      "0": fit,
      "1": () => actualSize(),
      ArrowLeft: () => (pansAcross ? panBy(step, 0) : go(-1)),
      ArrowRight: () => (pansAcross ? panBy(-step, 0) : go(1)),
      ArrowUp: () => panBy(0, step),
      ArrowDown: () => panBy(0, -step),
      "[": () => go(-1),
      "]": () => go(1),
    };
    const handler = handlers[event.key];
    if (handler && !(event.target instanceof HTMLElement && event.target.matches("input"))) {
      event.preventDefault();
      handler();
    }
  }

  const sizeLabel = (size: Size) => `${String(size.width)} × ${String(size.height)}`;
</script>

{#snippet details(image: ViewerImage)}
  <p {...style("text-xs text-white/70 tabular-nums")} aria-live="polite">
    {#if showingOriginal}
      {$t`Original · ${sizeLabel(natural)}`}
    {:else if originalState === "loading"}
      {$t`Encoded · ${sizeLabel(encoded ?? natural)} · Loading the original…`}
    {:else if image.sourceInfo && !originalWanted && (encoded?.width ?? 0) < image.sourceInfo.width}
      {$t`Encoded · ${sizeLabel(encoded ?? natural)} · The original (${sizeLabel(natural)}) cannot be shown here`}
    {:else if originalState === "failed"}
      {$t`Encoded · ${sizeLabel(encoded ?? natural)} · The original could not be loaded`}
    {:else}
      {$t`Encoded · ${sizeLabel(encoded ?? natural)}`}
    {/if}
    {#if images.length > 1}
      · {index + 1} / {images.length}
    {/if}
  </p>
  {#if image.sourceFile || image.sourceInfo}
    <p
      {...style(
        "text-xs text-white/70 tabular-nums",
        "max-split:line-clamp-2 max-split:wrap-anywhere split:truncate",
      )}
    >
      {[
        image.sourceFile?.filename,
        image.sourceFile ? bytes.format(image.sourceFile.byteSize) : null,
        image.sourceInfo ? formatSourceImageInfo(image.sourceInfo) : null,
      ]
        .filter(Boolean)
        .join(" · ")}
    </p>
  {/if}
{/snippet}

{#snippet tools(image: ViewerImage)}
  <button
    {...style(
      "text-white bg-transparent button-icon-shape hover:bg-white/10 max-split:button-size-md",
    )}
    type="button"
    aria-label={$t`Zoom out`}
    data-tooltip={$t`Zoom out (-)`}
    onclick={() => {
      zoomBy(1 / 1.25);
    }}
  >
    <span {...style("icon-lucide--zoom-out")}></span>
  </button>
  <span {...style("min-w-14 text-center text-sm tabular-nums")} aria-live="polite">{percent}%</span>
  <button
    {...style(
      "text-white bg-transparent button-icon-shape hover:bg-white/10 max-split:button-size-md",
    )}
    type="button"
    aria-label={$t`Zoom in`}
    data-tooltip={$t`Zoom in (+)`}
    onclick={() => {
      zoomBy(1.25);
    }}
  >
    <span {...style("icon-lucide--zoom-in")}></span>
  </button>
  <button
    {...style(
      "text-white bg-transparent button-icon-shape hover:bg-white/10 max-split:button-size-md",
    )}
    type="button"
    aria-label={$t`Fit to screen`}
    data-tooltip={$t`Fit to screen (0)`}
    onclick={fit}
  >
    <span {...style("icon-lucide--maximize")}></span>
  </button>
  <button
    {...style(
      "text-xs text-white font-semibold bg-transparent button-icon-shape hover:bg-white/10 max-split:button-size-md",
    )}
    type="button"
    aria-label={$t`Actual size`}
    data-tooltip={$t`Actual size (1)`}
    onclick={() => {
      actualSize();
    }}
  >
    1:1
  </button>
  {#if app.canExport && image.downloadPath}
    <button
      {...style(
        "text-white bg-transparent button-icon-shape hover:bg-white/10 max-split:button-size-md",
      )}
      type="button"
      aria-label={$t`Export original`}
      data-tooltip={$t`Export original`}
      onclick={() => {
        void app.library.saveMedia([image.id], "original");
      }}
    >
      <span {...style("icon-lucide--download")}></span>
    </button>
  {/if}
  {#if manageHref}
    <a
      {...style(
        "text-white bg-transparent button-icon-shape hover:bg-white/10 max-split:button-size-md",
      )}
      href={manageHref}
      aria-label={$t`Manage images`}
      data-tooltip={$t`Manage images`}
    >
      <span {...style("icon-lucide--images")}></span>
    </a>
  {/if}
{/snippet}

<dialog
  bind:this={dialog}
  {...style(
    // Prevent long filenames from expanding the grid column and pushing the image or controls off-screen.
    "fixed inset-0 grid overflow-hidden m-0 size-full max-h-none max-w-none p-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] text-white bg-black border-0",
    "[--viewer-inset-left:max(1rem,var(--safe-area-left))] [--viewer-inset-right:max(1rem,var(--safe-area-right))] [--viewer-inset-top:calc(0.75rem+var(--safe-area-top))]",
    "not-[[open]]:hidden",
  )}
  aria-label={image ? $t`Image: ${image.name}` : $t`Image viewer`}
  onclose={() => {
    index = -1;
    loadToken += 1;
  }}
  onkeydown={keyDown}
>
  {#if image}
    <!-- In the Windows app this header acts as the title bar (matching window button height) and
         shows only the filename; metadata and tools move to the footer below the image. -->
    <header
      {...style(
        "flex pt-(--viewer-inset-top) pr-(--viewer-inset-right) pb-3 pl-(--viewer-inset-left) items-center gap-1 border-white/10 border-b title-bar-drag title-bar-end title-bar:h-12 title-bar:py-0 title-bar:pl-1.5",
      )}
      data-title-bar-content
    >
      <!-- Render dialog window buttons above the page's own title bar controls. -->
      <div {...style("absolute top-0 right-0 pointer-events-none")}>
        <WindowButtons />
      </div>
      <!-- Use a back arrow in title-bar mode to avoid showing a second X next to the window close button. -->
      <div {...style("hidden flex-none title-bar-fade title-bar:flex")}>
        <button
          {...style("text-white bg-transparent button-icon-shape hover:bg-white/10")}
          type="button"
          aria-label={$t`Close`}
          data-tooltip={$t`Close (Esc)`}
          onclick={close}
        >
          <span {...style("icon-lucide--arrow-left")}></span>
        </button>
      </div>
      <div {...style("me-3 min-w-0 flex-1 not-title-bar:select-text")}>
        <h2 {...style("truncate text-base font-semibold title-bar-fade title-bar:text-sm")}>
          {image.name}
        </h2>
        <div {...style("title-bar:hidden")}>
          {@render details(image)}
        </div>
      </div>
      <div {...style("flex items-center gap-1 max-split:hidden title-bar:hidden")}>
        {@render tools(image)}
      </div>
      <div {...style("flex flex-none title-bar:hidden")}>
        <button
          {...style(
            "text-white bg-transparent button-icon-shape hover:bg-white/10 max-split:button-size-md",
          )}
          type="button"
          aria-label={$t`Close`}
          data-tooltip={$t`Close (Esc)`}
          onclick={close}
        >
          <span {...style("icon-lucide--x")}></span>
        </button>
      </div>
    </header>
    <div
      bind:this={stageElement}
      {...style(
        "relative overflow-hidden touch-none select-none",
        dragging ? "cursor-grabbing" : "cursor-grab",
      )}
      role="presentation"
      onwheel={(event) => {
        event.preventDefault();
        zoomBy(Math.exp(-event.deltaY * 0.002), focusOf(event.clientX, event.clientY));
      }}
      ondblclick={(event) => {
        toggleZoom(focusOf(event.clientX, event.clientY));
      }}
      onpointerdown={pointerDown}
      onpointermove={pointerMove}
      onpointerup={pointerUp}
      onpointercancel={pointerUp}
    >
      {#if shownSrc}
        <!-- Key by image ID so the previous image is not stretched to the next image's dimensions while loading. -->
        {#key image.id}
          <img
            {...style(
              "absolute top-1/2 left-1/2 h-(--height) w-(--width) max-w-none bg-(image:--backdrop) bg-size-[100%_100%] origin-center [transform:var(--transform)] pointer-events-none",
              loadedId === image.id && view.scale > 1 && "[image-rendering:pixelated]",
              {
                "--backdrop":
                  loadedId === image.id
                    ? "none"
                    : (placeholderBackdrop(image.placeholder) ?? "none"),
                "--width": `${String(natural.width)}px`,
                "--height": `${String(natural.height)}px`,
                "--transform": `translate(-50%,-50%) translate(${String(view.offset.x)}px,${String(view.offset.y)}px) scale(${String(view.scale)})`,
              },
            )}
            src={shownSrc}
            alt={image.name}
            draggable="false"
            onload={() => {
              loadedId = image.id;
            }}
          />
        {/key}
      {/if}
      {#if images.length > 1}
        <button
          {...style(
            "absolute top-1/2 left-3 text-white bg-black/50 -translate-y-1/2 button-icon-shape hover:bg-black/70",
          )}
          type="button"
          aria-label={$t`Previous image`}
          data-tooltip={$t`Previous image ([)`}
          onpointerdown={(event) => {
            event.stopPropagation();
          }}
          onclick={() => {
            go(-1);
          }}
        >
          <span {...style("icon-lucide--chevron-left")}></span>
        </button>
        <button
          {...style(
            "absolute top-1/2 right-3 text-white bg-black/50 -translate-y-1/2 button-icon-shape hover:bg-black/70",
          )}
          type="button"
          aria-label={$t`Next image`}
          data-tooltip={$t`Next image (])`}
          onpointerdown={(event) => {
            event.stopPropagation();
          }}
          onclick={() => {
            go(1);
          }}
        >
          <span {...style("icon-lucide--chevron-right")}></span>
        </button>
      {/if}
    </div>
    <!-- On mobile, tools render below the image; in the Windows app, metadata details also move here. -->
    <footer
      {...style(
        "hidden pr-(--viewer-inset-right) pb-(--safe-area-bottom) pl-(--viewer-inset-left) items-center border-white/10 border-t max-split:flex max-split:px-2 max-split:flex-col max-split:items-stretch title-bar:flex",
      )}
    >
      <div
        {...style(
          "hidden min-w-0 py-2.5 flex-1 select-text max-split:px-2 max-split:pb-0 title-bar:block",
        )}
      >
        {@render details(image)}
      </div>
      <div {...style("flex h-14 flex-none items-center gap-1 max-split:justify-around")}>
        {@render tools(image)}
      </div>
    </footer>
  {/if}
</dialog>
