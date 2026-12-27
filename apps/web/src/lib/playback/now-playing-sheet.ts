/**
 * Extra height in pixels above the sheet's content where top corner rounding is applied, so rounded
 * corners are visible while dragging and slide past the top edge when fully open.
 */
export const SHEET_LIP = 16;

/** Callbacks allowing the Now Playing sheet to report drag and dismissal actions to the player bar. */
export interface NowPlayingSheetControl {
  /** Updates the sheet's vertical drag offset in pixels. */
  drag(offset: number): void;
  /** Ends the drag gesture, settling the sheet closed when `close` is true or snapping it back open. */
  release(close: boolean): void;
  /** Dismisses the sheet (used by the close button and Escape key). */
  close(): void;
}

declare global {
  namespace App {
    interface PageState {
      /** True when Now Playing is presented as a shallow-routed sheet overlay over the current page. */
      nowPlayingSheet?: boolean;
    }
  }
}
