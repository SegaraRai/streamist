/**
 * How far, in pixels, the sheet reaches above its content. Its corners are rounded within this, so
 * that they show while it moves and are past the top of the screen once it is open.
 */
export const SHEET_LIP = 16;

/** What Now Playing, lying over a page as a sheet, tells the player bar that owns it. */
export interface NowPlayingSheetControl {
  /** The sheet follows a pull down by this many pixels. */
  drag(offset: number): void;
  /** The pull ended: put the sheet away, or bring it back up. */
  release(close: boolean): void;
  /** Put the sheet away, as the close button and Escape do. */
  close(): void;
}

declare global {
  namespace App {
    interface PageState {
      /** Now Playing lies over the page, which stays where it was beneath it. */
      nowPlayingSheet?: boolean;
    }
  }
}
