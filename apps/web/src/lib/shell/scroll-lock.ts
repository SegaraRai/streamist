let lockCount = 0;
let lockedScrollY = 0;
let previousBodyStyles = {
  position: "",
  top: "",
  width: "",
};
let previousRootOverflow = "";

function acquire() {
  lockCount += 1;
  if (lockCount !== 1) {
    return;
  }
  lockedScrollY = window.scrollY;
  previousRootOverflow = document.documentElement.style.overflow;
  previousBodyStyles = {
    position: document.body.style.position,
    top: document.body.style.top,
    width: document.body.style.width,
  };
  document.documentElement.style.overflow = "hidden";
  document.body.style.position = "fixed";
  document.body.style.top = `-${String(lockedScrollY)}px`;
  // No scrollbar of the body's own: the root keeps its gutter (`scrollbar-gutter: stable`), and a
  // second one would narrow the page while it is locked.
  document.body.style.width = "100%";
}

function release() {
  if (lockCount === 0) {
    return;
  }
  lockCount -= 1;
  if (lockCount !== 0) {
    return;
  }
  document.documentElement.style.overflow = previousRootOverflow;
  document.body.style.position = previousBodyStyles.position;
  document.body.style.top = previousBodyStyles.top;
  document.body.style.width = previousBodyStyles.width;
  window.scrollTo({
    top: lockedScrollY,
    behavior: "auto",
  });
}

export function scrollLock(_node: HTMLElement, locked: boolean) {
  let active = false;
  const update = (next: boolean) => {
    if (next === active) {
      return;
    }
    active = next;
    if (active) {
      acquire();
    } else {
      release();
    }
  };
  update(locked);
  return {
    update,
    destroy() {
      if (active) {
        release();
      }
    },
  };
}
