import type { PlaceholderArtworkKind } from "#lib/theme/placeholder-artwork.ts";
import type { PaletteLike } from "#lib/theme/visual-palette.ts";

export type PageHeaderArtwork = {
  id: string;
  title: string;
  accent: string;
  artwork?: {
    src: string;
    srcset?: string;
    width?: number;
    height?: number;
    palette: PaletteLike;
  };
  kind: Exclude<PlaceholderArtworkKind, "account">;
};

export type PageHeaderInfo = {
  title: string;
  eyebrow?: string;
  artwork?: PageHeaderArtwork;
};

export class PageHeaderState {
  info = $state<PageHeaderInfo>();
  sourceVisible = $state(true);
  #owner: symbol | undefined;

  register(owner: symbol, info: PageHeaderInfo) {
    this.#owner = owner;
    this.info = info;
    this.sourceVisible = true;
  }

  update(owner: symbol, info: PageHeaderInfo) {
    if (this.#owner === owner) {
      this.info = info;
    }
  }

  setSourceVisible(owner: symbol, visible: boolean) {
    if (this.#owner === owner) {
      this.sourceVisible = visible;
    }
  }

  unregister(owner: symbol) {
    if (this.#owner !== owner) {
      return;
    }
    this.#owner = undefined;
    this.info = undefined;
    this.sourceVisible = true;
  }
}

export const pageHeader = new PageHeaderState();
