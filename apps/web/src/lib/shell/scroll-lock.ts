import type { Attachment } from "svelte/attachments";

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
  // Keep body at 100% width; root preserves the scrollbar gutter (`scrollbar-gutter: stable`), so
  // an extra body scrollbar would narrow the layout while locked.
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

export function scrollLock(locked: boolean): Attachment<HTMLElement> {
  return () => {
    if (!locked) {
      return undefined;
    }

    acquire();
    return () => {
      release();
    };
  };
}
