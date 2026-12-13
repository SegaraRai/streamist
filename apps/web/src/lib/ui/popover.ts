export function closePopoverOnAction(node: HTMLElement): { destroy(): void } {
  const closeOnAction = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) {
      return;
    }
    const action = event.target.closest("button, a[href]");
    if (!action || action.hasAttribute("popovertarget")) {
      return;
    }
    node.hidePopover();
  };
  node.addEventListener("click", closeOnAction);
  return {
    destroy: () => node.removeEventListener("click", closeOnAction),
  };
}

export function closeDialogOnBackdrop(node: HTMLDialogElement): { destroy(): void } {
  const close = (event: MouseEvent) => {
    const bounds = node.getBoundingClientRect();
    if (
      event.target === node &&
      (event.clientX < bounds.left ||
        event.clientX > bounds.right ||
        event.clientY < bounds.top ||
        event.clientY > bounds.bottom)
    ) {
      node.close();
    }
  };
  node.addEventListener("click", close);
  return {
    destroy: () => node.removeEventListener("click", close),
  };
}
