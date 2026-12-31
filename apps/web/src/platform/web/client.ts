import { updated } from "$app/state";

import { fixturePageOutdated, fixtureUpdate } from "#fixtures/update";
import { fixtureCanConvertLocally } from "#fixtures/upload";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { MediaFolder } from "#lib/offline/media-folder.ts";

/** Loads the third-party license text bundled with the web client. */
export async function loadLicenses(): Promise<string> {
  return (await import("#lib/about/licenses-web.txt?raw")).default;
}

/** Active client platform identifier. */
export const platform: "web" | "native" = "web";

/** Browsers store the offline shell and downloaded media via a service worker. */
export const usesServiceWorker = true;

export function installPlatform(_client: ClientContext): void {
  // Browsers use the default fetch transport, media URLs, and Cache Storage downloads.
}

/** Returns the root path for switching profiles; browser URLs do not encode a profile scope. */
export async function openProfile(
  _client: ClientContext,
  _profile: string | null,
): Promise<string> {
  return "/";
}

/** Returns the server origin for the current account (the page's own origin in the browser). */
export async function instanceOrigin(_client: ClientContext): Promise<string | null> {
  return location.origin;
}

/** Returns the instance origin during SSR and initial render (the page's own origin). */
export function renderedInstanceOrigin(url: { origin: string }): string | null {
  return url.origin;
}

/** Always null in the browser because storage location is managed by the browser. */
export async function mediaFolder(): Promise<MediaFolder | null> {
  return null;
}

export async function chooseMediaFolder(_title: string): Promise<boolean> {
  return false;
}

export async function resetMediaFolder(): Promise<void> {
  // Native only.
}

/** Only the native host has a transcoder; fixture scenarios may opt in to preview its UI. */
export async function canConvertLocally(): Promise<boolean> {
  return fixtureCanConvertLocally();
}

export async function handOverOriginal(
  _client: ClientContext,
  _sourceFileId: string,
  _file: Blob,
): Promise<void> {
  // Native only.
}

export async function convertLocally(
  _client: ClientContext,
  _jobId: string,
  _sourceFileIds: readonly string[],
): Promise<void> {
  // Native only.
}

export interface ClosingChoice {
  what: "app" | "window";
  stays: boolean;
}

/** Always null in the browser because window/tab closing behavior is controlled by the browser. */
export async function closingChoice(): Promise<ClosingChoice | null> {
  return null;
}

export async function chooseClosing(_stays: boolean): Promise<void> {
  // Native only.
}

export interface CloseQuestion {
  title: string;
  message: string;
  close: string;
  stay: string;
}

export async function askBeforeClosing(_question: CloseQuestion | null): Promise<void> {
  // Browsers display their own native confirmation dialog when `beforeunload` is handled.
}

export interface AvailableUpdate {
  version: string;
  /** Whether the app can install the update directly rather than linking to a download page. */
  installs: boolean;
  /** Whether the app automatically relaunches after installing the update. */
  reopens: boolean;
}

/** Web pages always match the server version; fixture scenarios may opt in to preview update UI. */
export async function canUpdate(): Promise<boolean> {
  return fixtureUpdate() !== undefined;
}

export async function checkForUpdate(): Promise<AvailableUpdate | null> {
  return fixtureUpdate() ?? null;
}

export async function installUpdate(_onProgress: (percent: number) => void): Promise<void> {
  // Native only.
}

/**
 * Whether the server has a newer release than the one this page was opened with. An open page, such
 * as an installed web app, keeps running its release until it is loaded again.
 */
export function pageOutdated(): boolean {
  return updated.current || fixturePageOutdated();
}

export async function switchAccount(): Promise<void> {
  // Native only: browser sessions are scoped to the origin.
}

export async function leaveAccount(): Promise<void> {
  // Native only: browsers manage their own navigation history.
}
