import type { Attachment } from "svelte/attachments";

/**
 * Streamist draws its own scrollbars: thin thumbs that lie over the content instead of taking a
 * strip of the layout away. Each is moved by a scroll-driven animation where the browser has
 * them, so it never trails the content by a frame; a mouse sees them always, a touch screen only
 * while something scrolls (see theme.css).
 *
 * - `scrollbar` gives a scroll container its thumbs, for either axis that overflows.
 * - `pageScrollbar` gives the document its thumb, in a track beside the page's content.
 */

const MIN_LENGTH = 32;
const SETTLE_MS = 900;

const scrollTimeline = typeof CSS !== "undefined" && CSS.supports("animation-timeline: scroll()");

type Axis = "x" | "y";

function pixels(value: string) {
  const number = Number.parseFloat(value);
  return Number.isFinite(number) ? number : 0;
}

/** One thumb along one axis of a scroller, over a track of a given length. */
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

  /** Lays the thumb along a track of `length` pixels; hidden when nothing scrolls. */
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

  /** Shows the thumb for a moment on touch screens, where it hides at rest. */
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
    // Dragging scrolls straight to where the thumb points, without smoothing or snapping.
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
 * The rail is a zero-size sticky box at the start of the container: it stays at the scrollport's
 * corner, so the thumbs in it move and clip with the container but not with its content.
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
      // The rail sits where the content starts, inside the padding, and sticks there: a sticky box
      // keeps clear of its scroll container's padding. The thumbs reach back over the padding to
      // the scrollport's edges. Nothing about it takes room, so the content lays out as without it.
      const top = pixels(style.paddingTop);
      const left = pixels(style.paddingLeft);
      rail.style.marginBottom = style.rowGap === "normal" ? "" : `-${style.rowGap}`;
      rail.style.marginRight = style.columnGap === "normal" ? "" : `-${style.columnGap}`;
      // Content clipped along an axis overflows it too, but only an axis that scrolls gets a thumb.
      const vertical = /auto|scroll/.test(style.overflowY) && y.scrollable;
      const horizontal = /auto|scroll/.test(style.overflowX) && x.scrollable;
      const corner = vertical && horizontal ? thickness + inset : 0;
      // Scroll padding marks what sticky bars cover, such as a panel's tabs; the track stays clear.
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

    // Everything observed anew is reported once it is laid out, which places the thumbs before they
    // show. Reading the sizes here would lay out the page at once, for each of many scrollers.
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
  /** The player bar is showing, so the track ends above it. */
  player: boolean;
}

/**
 * The document keeps scrolling itself, so that the browser keeps its scroll restoration, find,
 * and keys. Its thumb runs in a track on a zero-height rail that sticks below the header at the
 * top of the page's own box: the track sits at the page's right edge wherever the page is, beside
 * a side panel that makes room or under one that lies over it, with no position of its own to keep
 * in step. CSS ends it above the bars at the bottom.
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

    // First in the page, so that it sticks from the top of the page's box; it takes no room.
    node.prepend(rail);

    let seen = window.scrollY;

    function place() {
      thumb.place(track.clientHeight);
    }

    // Locking the page scrolls it to its top, and unlocking it back to where it was (see
    // scroll-lock.ts). Nobody scrolled then, so neither shows the thumb.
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
