/**
 * Keeps the focus inside an element that covers the page, as a modal dialog would, while it is
 * not one: everything around it is inert while `active`, and the focus goes back where it was.
 * Keyboard shortcuts, which listen on the window, still work.
 *
 * An element that sets its own `inert` is marked `data-inert-managed` and left alone: setting and
 * clearing it here would fight its own updates. It must be inert itself while the cover is up.
 */
export function isolateFocus(node: HTMLElement, active: boolean) {
  let release: (() => void) | null = null;

  function apply(on: boolean) {
    if (on && !release) {
      const previous =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const madeInert: HTMLElement[] = [];
      for (let element: HTMLElement = node; element.parentElement;) {
        const parent: HTMLElement = element.parentElement;
        for (const sibling of parent.children) {
          if (
            sibling !== element &&
            sibling instanceof HTMLElement &&
            !sibling.inert &&
            !sibling.hasAttribute("data-inert-managed")
          ) {
            sibling.inert = true;
            madeInert.push(sibling);
          }
        }
        element = parent;
      }
      if (!node.contains(document.activeElement)) {
        node.focus({
          preventScroll: true,
        });
      }
      release = () => {
        for (const element of madeInert) {
          element.inert = false;
        }
        if (previous?.isConnected && !node.contains(previous)) {
          previous.focus({
            preventScroll: true,
          });
        }
      };
    } else if (!on && release) {
      release();
      release = null;
    }
  }

  apply(active);
  return {
    update: apply,
    destroy: () => {
      apply(false);
    },
  };
}
