import type { Action } from "svelte/action";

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
const INSET = 3;
const THICKNESS = 6;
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
export const scrollbar: Action<HTMLElement, boolean | undefined> = (node, enabled = true) => {
  let parts: {
    rail: HTMLDivElement;
    y: Thumb;
    x: Thumb;
    resize: ResizeObserver;
    mutations: MutationObserver;
  } | null = null;

  function place() {
    if (!parts) {
      return;
    }
    const { rail, y, x } = parts;
    const style = getComputedStyle(node);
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
    const corner = vertical && horizontal ? THICKNESS + INSET : 0;
    // Scroll padding marks what sticky bars cover, such as a panel's tabs; the track stays clear.
    const start = pixels(style.scrollPaddingTop);
    const end = pixels(style.scrollPaddingBottom);
    y.element.style.top = `${String(start + INSET - top)}px`;
    y.element.style.left = `${String(node.clientWidth - INSET - THICKNESS - left)}px`;
    y.place(vertical ? node.clientHeight - start - end - INSET * 2 - corner : 0);
    x.element.style.left = `${String(INSET - left)}px`;
    x.element.style.top = `${String(node.clientHeight - INSET - THICKNESS - top)}px`;
    x.place(horizontal ? node.clientWidth - INSET * 2 - corner : 0);
  }

  function observe() {
    if (!parts) {
      return;
    }
    parts.resize.disconnect();
    parts.resize.observe(node);
    for (const child of node.children) {
      if (child !== parts.rail) {
        parts.resize.observe(child);
      }
    }
  }

  function onScroll() {
    if (!parts) {
      return;
    }
    place();
    if (parts.y.scrollable) {
      parts.y.flash();
    }
    if (parts.x.scrollable) {
      parts.x.flash();
    }
  }

  function enable() {
    if (parts) {
      return;
    }
    const rail = document.createElement("div");
    rail.className = "scrollbar-rail";
    rail.setAttribute("aria-hidden", "true");
    const y = new Thumb("y", node);
    const x = new Thumb("x", node);
    rail.append(y.element, x.element);
    parts = {
      rail,
      y,
      x,
      resize: new ResizeObserver(place),
      mutations: new MutationObserver(() => {
        observe();
        place();
      }),
    };
    node.dataset.scrollbar = "";
    node.prepend(rail);
    node.addEventListener("scroll", onScroll, {
      passive: true,
    });
    parts.mutations.observe(node, {
      childList: true,
    });
    observe();
    place();
  }

  function disable() {
    if (!parts) {
      return;
    }
    delete node.dataset.scrollbar;
    node.removeEventListener("scroll", onScroll);
    parts.resize.disconnect();
    parts.mutations.disconnect();
    parts.y.destroy();
    parts.x.destroy();
    parts.rail.remove();
    parts = null;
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

export interface PageScrollbarOptions {
  /** The player bar is showing, so the track ends above it. */
  player: boolean;
  /** A side panel lies at the right, so the track runs along its left edge. */
  panel: boolean;
}

/**
 * The document keeps scrolling itself, so that the browser keeps its scroll restoration, find,
 * and keys; its thumb runs in a fixed track that CSS places clear of the header, the player bar,
 * and an open side panel.
 */
export const pageScrollbar: Action<HTMLElement, PageScrollbarOptions> = (node, options) => {
  const root = document.documentElement;
  const track = document.createElement("div");
  track.className = "page-scrollbar-track";
  track.setAttribute("aria-hidden", "true");
  const thumb = new Thumb("y", root);
  thumb.element.dataset.page = "";
  track.append(thumb.element);
  // Inside the shell, which defines the sizes CSS places it with, such as the side panel's width.
  node.append(track);

  function place() {
    thumb.place(track.clientHeight);
  }

  function onScroll() {
    place();
    thumb.flash();
  }

  function apply(next: PageScrollbarOptions) {
    track.dataset.player = String(next.player);
    track.dataset.panel = String(next.panel);
  }

  const resize = new ResizeObserver(place);
  resize.observe(track);
  resize.observe(document.body);
  window.addEventListener("scroll", onScroll, {
    passive: true,
  });
  apply(options);
  place();

  return {
    update: apply,
    destroy() {
      resize.disconnect();
      window.removeEventListener("scroll", onScroll);
      thumb.destroy();
      track.remove();
    },
  };
};
