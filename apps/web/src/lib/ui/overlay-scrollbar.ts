import type { Action } from "svelte/action";

const MIN_THUMB = 32;
const INSET = 3;

// The browser moves the thumb with the scroll itself where it can, so it never lags a frame.
const scrollTimeline = typeof CSS !== "undefined" && CSS.supports("animation-timeline: scroll()");

/**
 * Replaces the native scrollbar of a scroll container with a thin thumb that lies over the
 * content and can be dragged. The native
 * one takes a strip of the layout away, which a stage such as the full player cannot spare.
 */
export const overlayScrollbar: Action<HTMLElement, boolean | undefined> = (
  node,
  enabled = true,
) => {
  let active = false;
  let positioned = false;
  let rail: HTMLDivElement | null = null;
  let thumb: HTMLDivElement | null = null;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let drag: {
    y: number;
    scrollTop: number;
  } | null = null;
  const resize = new ResizeObserver(() => {
    place();
  });
  const mutations = new MutationObserver(() => {
    observeChildren();
    place();
  });

  function observeChildren() {
    resize.disconnect();
    resize.observe(node);
    for (const child of node.children) {
      if (child !== rail) {
        resize.observe(child);
      }
    }
  }

  function geometry() {
    const { scrollHeight, clientHeight, scrollTop } = node;
    if (scrollHeight <= clientHeight + 1) {
      return null;
    }
    const track = clientHeight - INSET * 2;
    const size = Math.max(MIN_THUMB, (track * clientHeight) / scrollHeight);
    const offset = ((track - size) * scrollTop) / (scrollHeight - clientHeight);
    return {
      size,
      offset,
      track,
    };
  }

  function place() {
    if (!rail || !thumb) {
      return;
    }
    const shape = geometry();
    thumb.hidden = !shape;
    if (!shape) {
      return;
    }
    // The rail stays at the top of the scrollport, so the thumb moves with the container and is
    // clipped with it, yet does not scroll with the content. Padding is undone to reach the edges.
    const padding = getComputedStyle(node);
    rail.style.marginTop = `-${padding.paddingTop}`;
    thumb.style.right = `calc(${String(INSET)}px - ${padding.paddingRight})`;
    thumb.style.height = `${String(shape.size)}px`;
    thumb.style.setProperty("--overlay-scrollbar-travel", `${String(shape.track - shape.size)}px`);
    if (!scrollTimeline) {
      thumb.style.translate = `0 ${String(shape.offset)}px`;
    }
  }

  // On touch screens the thumb shows only while the content moves (see theme.css).
  function onScroll() {
    place();
    if (!thumb) {
      return;
    }
    thumb.dataset.scrolling = "true";
    clearTimeout(settle);
    settle = setTimeout(() => {
      if (thumb) {
        thumb.dataset.scrolling = "false";
      }
    }, 900);
  }

  function startDrag(event: PointerEvent) {
    if (!thumb) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    thumb.setPointerCapture(event.pointerId);
    drag = {
      y: event.clientY,
      scrollTop: node.scrollTop,
    };
    thumb.dataset.dragging = "true";
  }

  function moveDrag(event: PointerEvent) {
    const shape = geometry();
    if (!drag || !shape) {
      return;
    }
    const ratio = (node.scrollHeight - node.clientHeight) / (shape.track - shape.size);
    // Dragging the thumb scrolls straight to where it points, without snapping on the way.
    node.style.scrollBehavior = "auto";
    node.scrollTop = drag.scrollTop + (event.clientY - drag.y) * ratio;
  }

  function endDrag() {
    drag = null;
    node.style.scrollBehavior = "";
    if (thumb) {
      thumb.dataset.dragging = "false";
    }
    place();
  }

  function enable() {
    if (active) {
      return;
    }
    active = true;
    node.dataset.overlayScrollbar = "";
    // The thumb is placed against the container.
    if (getComputedStyle(node).position === "static") {
      node.style.position = "relative";
      positioned = true;
    }
    rail = document.createElement("div");
    rail.className = "overlay-scrollbar-rail";
    rail.setAttribute("aria-hidden", "true");
    thumb = document.createElement("div");
    thumb.className = "overlay-scrollbar-thumb";
    rail.append(thumb);
    thumb.addEventListener("pointerdown", startDrag);
    thumb.addEventListener("pointermove", moveDrag);
    thumb.addEventListener("pointerup", endDrag);
    thumb.addEventListener("pointercancel", endDrag);
    // First, so that it sticks from the start of the content.
    node.prepend(rail);
    node.addEventListener("scroll", onScroll, {
      passive: true,
    });
    window.addEventListener("resize", place);
    observeChildren();
    mutations.observe(node, {
      childList: true,
    });
    place();
  }

  function disable() {
    if (!active) {
      return;
    }
    active = false;
    delete node.dataset.overlayScrollbar;
    if (positioned) {
      node.style.position = "";
      positioned = false;
    }
    node.removeEventListener("scroll", onScroll);
    clearTimeout(settle);
    window.removeEventListener("resize", place);
    resize.disconnect();
    mutations.disconnect();
    rail?.remove();
    rail = null;
    thumb = null;
  }

  if (enabled) {
    enable();
  }

  return {
    update(next = true) {
      if (next) {
        enable();
      } else {
        disable();
      }
    },
    destroy: disable,
  };
};
