import type { Attachment } from "svelte/attachments";

export interface VirtualScrollMeasurement {
  scrollTop: number;
  viewportHeight: number;
}

export interface VirtualScrollViewportOptions {
  root?: HTMLElement;
  onMeasure: (measurement: VirtualScrollMeasurement) => void;
}

export function virtualScrollOffset(
  rootScrollTop: number,
  rootTop: number,
  contentTop: number,
  selfScrolling: boolean,
): number {
  if (selfScrolling) {
    return Math.max(0, rootScrollTop);
  }
  const contentOffset = contentTop - rootTop + rootScrollTop;
  return Math.max(0, rootScrollTop - contentOffset);
}

export function virtualScrollViewport(
  options: VirtualScrollViewportOptions,
): Attachment<HTMLElement> {
  return (node) => {
    const root = options.root ?? node;

    const measure = () => {
      const rootRect = root.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      options.onMeasure({
        scrollTop: virtualScrollOffset(root.scrollTop, rootRect.top, nodeRect.top, root === node),
        viewportHeight: root.clientHeight,
      });
    };

    root.addEventListener("scroll", measure, { passive: true });

    const observer = new ResizeObserver(measure);
    observer.observe(root);
    if (root !== node) {
      observer.observe(node);
    }

    measure();

    return () => {
      root.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  };
}
