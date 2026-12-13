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
  node: HTMLElement,
  initialOptions: VirtualScrollViewportOptions,
) {
  let options = initialOptions;
  let root = options.root ?? node;
  let observer: ResizeObserver | undefined;

  const measure = () => {
    const rootRect = root.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    options.onMeasure({
      scrollTop: virtualScrollOffset(root.scrollTop, rootRect.top, nodeRect.top, root === node),
      viewportHeight: root.clientHeight,
    });
  };

  const detach = () => {
    root.removeEventListener("scroll", measure);
    observer?.disconnect();
  };

  const attach = () => {
    root.addEventListener("scroll", measure, { passive: true });
    observer = new ResizeObserver(measure);
    observer.observe(root);
    if (root !== node) {
      observer.observe(node);
    }
    measure();
  };

  attach();

  return {
    update(nextOptions: VirtualScrollViewportOptions) {
      const nextRoot = nextOptions.root ?? node;
      options = nextOptions;
      if (nextRoot !== root) {
        detach();
        root = nextRoot;
        attach();
      } else {
        measure();
      }
    },
    destroy: detach,
  };
}
