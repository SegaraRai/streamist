import type { Attachment } from "svelte/attachments";

/**
 * Custom overlay scrollbars that do not consume layout width. Uses CSS scroll-driven animations
 * where supported so thumbs stay frame-accurate without JS scroll lag; always visible for mice
 * and shown transiently while scrolling on touch devices (see theme.css).
 *
 * - `scrollbar`: attaches overlay thumbs to any overflowing axis of a scroll container.
 * - `pageScrollbar`: attaches a document-level vertical thumb aligned to the page container edge.
 */

const MIN_LENGTH = 32;
const SETTLE_MS = 900;

const scrollTimeline = typeof CSS !== "undefined" && CSS.supports("animation-timeline: scroll()");

type Axis = "x" | "y";

function pixels(value: string) {
  const number = Number.parseFloat(value);
  return Number.isFinite(number) ? number : 0;
}

/** Overlay scrollbar thumb for a single scroll axis. */
class Thumb {
  readonly element = document.createElement("div");

  #length = 0;
  #size = 0;
  #drag: {
    pointer: number;
    start: number;
  } | null = null;
  #settle: ReturnType<typeof setTimeout> | undefined;

  readonly axis: Axis;
  readonly scroller: HTMLElement;

  constructor(axis: Axis, scroller: HTMLElement) {
    this.axis = axis;
    this.scroller = scroller;
    this.element.className = "scrollbar-thumb";
    this.element.dataset.axis = axis;
    this.element.addEventListener("pointerdown", this.#start);
    this.element.addEventListener("pointermove", this.#move);
    this.element.addEventListener("pointerup", this.#end);
    this.element.addEventListener("pointercancel", this.#end);
  }

  #metrics() {
    const { scroller } = this;
    return this.axis === "y"
      ? {
          total: scroller.scrollHeight,
          visible: scroller.clientHeight,
          at: scroller.scrollTop,
        }
      : {
          total: scroller.scrollWidth,
          visible: scroller.clientWidth,
          at: Math.abs(scroller.scrollLeft),
        };
  }

  /** Whether the scroller overflows along this axis. */
  get scrollable() {
    const { total, visible } = this.#metrics();
    return total > visible + 1;
  }

  /** Sizes and positions the thumb along a track of `length` pixels, hiding it when not scrollable. */
  place(length: number) {
    const { total, visible, at } = this.#metrics();
    const shown = total > visible + 1 && length > MIN_LENGTH;
    this.element.hidden = !shown;
    if (!shown) {
      return;
    }
    this.#length = length;
    this.#size = Math.max(MIN_LENGTH, (length * visible) / total);
    const travel = length - this.#size;
    const style = this.element.style;
    style.setProperty(this.axis === "y" ? "height" : "width", `${String(this.#size)}px`);
    style.setProperty("--scrollbar-travel", `${String(travel)}px`);
    if (!scrollTimeline) {
      const offset = (travel * at) / (total - visible);
      style.translate = this.axis === "y" ? `0 ${String(offset)}px` : `${String(offset)}px 0`;
    }
  }

  /** Temporarily reveals the thumb on touch devices, fading out after `SETTLE_MS`. */
  flash() {
    this.element.dataset.scrolling = "true";
    clearTimeout(this.#settle);
    this.#settle = setTimeout(() => {
      this.element.dataset.scrolling = "false";
    }, SETTLE_MS);
  }

  #start = (event: PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    this.element.setPointerCapture(event.pointerId);
    const at = this.axis === "y" ? this.scroller.scrollTop : this.scroller.scrollLeft;
    this.#drag = {
      pointer: this.axis === "y" ? event.clientY : event.clientX,
      start: at,
    };
    this.element.dataset.dragging = "true";
  };

  #move = (event: PointerEvent) => {
    if (!this.#drag) {
      return;
    }
    const { total, visible } = this.#metrics();
    const ratio = (total - visible) / Math.max(1, this.#length - this.#size);
    const moved = (this.axis === "y" ? event.clientY : event.clientX) - this.#drag.pointer;
    // Disable smooth scrolling during thumb drags so scrolling tracks the pointer immediately.
    this.scroller.style.scrollBehavior = "auto";
    if (this.axis === "y") {
      this.scroller.scrollTop = this.#drag.start + moved * ratio;
    } else {
      this.scroller.scrollLeft = this.#drag.start + moved * ratio;
    }
  };

  #end = () => {
    this.#drag = null;
    this.scroller.style.scrollBehavior = "";
    this.element.dataset.dragging = "false";
  };

  destroy() {
    clearTimeout(this.#settle);
    this.element.remove();
  }
}

/**
 * Attaches custom overlay scrollbars to a scroll container using a zero-size sticky rail so thumbs
 * stay pinned to the scrollport edges and clip with the container without affecting content layout.
 */
export function scrollbar(enabled = true): Attachment<HTMLElement> {
  return (node) => {
    if (!enabled) {
      return undefined;
    }

    const rail = document.createElement("div");
    rail.className = "scrollbar-rail";
    rail.setAttribute("aria-hidden", "true");

    const y = new Thumb("y", node);
    const x = new Thumb("x", node);
    rail.append(y.element, x.element);

    function place() {
      const style = getComputedStyle(node);
      const thickness = pixels(style.getPropertyValue("--scrollbar-thickness"));
      const inset = pixels(style.getPropertyValue("--scrollbar-inset"));
      // Position thumbs relative to the scrollport edges by offsetting the container's padding;
      // negative margins cancel flex/grid gaps so the zero-size rail does not shift content.
      const top = pixels(style.paddingTop);
      const left = pixels(style.paddingLeft);
      rail.style.marginBottom = style.rowGap === "normal" ? "" : `-${style.rowGap}`;
      rail.style.marginRight = style.columnGap === "normal" ? "" : `-${style.columnGap}`;
      // Only render thumbs for axes with `overflow: auto | scroll` (ignore `overflow: hidden` clipping).
      const vertical = /auto|scroll/.test(style.overflowY) && y.scrollable;
      const horizontal = /auto|scroll/.test(style.overflowX) && x.scrollable;
      const corner = vertical && horizontal ? thickness + inset : 0;
      // Respect `scroll-padding-top/bottom` so the vertical track stays clear of sticky bars.
      const start = pixels(style.scrollPaddingTop);
      const end = pixels(style.scrollPaddingBottom);
      y.element.style.top = `${String(start + inset - top)}px`;
      y.element.style.left = `${String(node.clientWidth - inset - thickness - left)}px`;
      y.place(vertical ? node.clientHeight - start - end - inset * 2 - corner : 0);
      x.element.style.left = `${String(inset - left)}px`;
      x.element.style.top = `${String(node.clientHeight - inset - thickness - top)}px`;
      x.place(horizontal ? node.clientWidth - inset * 2 - corner : 0);
    }

    const resize = new ResizeObserver(place);

    // Rely on ResizeObserver's initial callback after layout rather than reading geometry eagerly,
    // avoiding forced synchronous layouts across multiple scroll containers.
    function observe() {
      resize.disconnect();
      resize.observe(node);
      for (const child of node.children) {
        if (child !== rail) {
          resize.observe(child);
        }
      }
    }

    function onScroll() {
      place();
      if (y.scrollable) {
        y.flash();
      }
      if (x.scrollable) {
        x.flash();
      }
    }

    const mutations = new MutationObserver(observe);

    node.dataset.scrollbar = "";
    node.prepend(rail);
    node.addEventListener("scroll", onScroll, {
      passive: true,
    });
    mutations.observe(node, {
      childList: true,
    });
    observe();

    return () => {
      delete node.dataset.scrollbar;
      node.removeEventListener("scroll", onScroll);
      resize.disconnect();
      mutations.disconnect();
      y.destroy();
      x.destroy();
      rail.remove();
    };
  };
}

export interface PageScrollbarOptions {
  /** True when the bottom player bar is visible so the track stops above it. */
  player: boolean;
}

/**
 * Attaches an overlay scrollbar for document scrolling without replacing native `window` scroll
 * (preserving browser scroll restoration, find-in-page, and keyboard scrolling). Uses a sticky
 * zero-height rail inside the page container so the track stays aligned with the page's right edge
 * whether side panels are docked or overlaid.
 */
export function pageScrollbar(options: PageScrollbarOptions): Attachment<HTMLElement> {
  return (node) => {
    const root = document.documentElement;

    const rail = document.createElement("div");
    rail.className = "page-scrollbar-rail";
    rail.setAttribute("aria-hidden", "true");

    const track = document.createElement("div");
    track.className = "page-scrollbar-track";
    track.dataset.player = String(options.player);
    rail.append(track);

    const thumb = new Thumb("y", root);
    thumb.element.dataset.page = "";
    track.append(thumb.element);

    // Prepend the zero-height rail so it sticks to the top of the page container without taking space.
    node.prepend(rail);

    let seen = window.scrollY;

    function place() {
      thumb.place(track.clientHeight);
    }

    // Ignore synthetic scroll events caused by `scroll-lock.ts` toggling fixed body positioning.
    function onScroll() {
      place();
      if (!thumb.scrollable || Math.abs(window.scrollY - seen) < 1) {
        return;
      }
      seen = window.scrollY;
      thumb.flash();
    }

    const resize = new ResizeObserver(place);
    resize.observe(track);
    resize.observe(document.body);

    window.addEventListener("scroll", onScroll, {
      passive: true,
    });

    return () => {
      resize.disconnect();
      window.removeEventListener("scroll", onScroll);
      thumb.destroy();
      rail.remove();
    };
  };
}
