import { getContext, setContext, type ComponentProps } from "svelte";

import type Artwork from "#lib/ui/Artwork.svelte";

const KEY = Symbol("menu-sheet-subject");

/** The item that a menu acts on, named at the top of its bottom sheets. */
export interface MenuSubject {
  title: string;
  subtitle?: string | undefined;
  artwork?: Pick<ComponentProps<typeof Artwork>, "id" | "title" | "artwork" | "kind"> | undefined;
}

/** Declares what a menu acts on, so that its submenus can name it too. */
export function setMenuSubject(subject: () => MenuSubject | undefined): void {
  setContext(KEY, subject);
}

/** Returns a getter for what the surrounding menu acts on. */
export function useMenuSubject(): () => MenuSubject | undefined {
  return getContext<(() => MenuSubject | undefined) | undefined>(KEY) ?? (() => undefined);
}
