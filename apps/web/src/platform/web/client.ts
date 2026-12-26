import { fixtureUpdate } from "#fixtures/update";
import { fixtureCanConvertLocally } from "#fixtures/upload";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { MediaFolder } from "#lib/offline/media-folder.ts";

/** The licenses of the libraries in this client. */
export async function loadLicenses(): Promise<string> {
  return (await import("#lib/about/licenses-web.txt?raw")).default;
}

/** The client the page runs in. */
export const platform: "web" | "native" = "web";

/** Browsers keep the offline shell and downloaded media in a service worker. */
export const usesServiceWorker = true;

export function installPlatform(_client: ClientContext): void {
  // Browsers use the default fetch transport, media URLs, and Cache Storage downloads.
}

/** The path that opens `profile`. The browser's URLs do not name a profile. */
export async function openProfile(
  _client: ClientContext,
  _profile: string | null,
): Promise<string> {
  return "/";
}

/** The origin of the server the page's account belongs to. */
export async function instanceOrigin(_client: ClientContext): Promise<string | null> {
  return location.origin;
}

/** The instance's address as a first render, on the server too, knows it: the page's own. */
export function renderedInstanceOrigin(url: { origin: string }): string | null {
  return url.origin;
}

/** Null where the app cannot choose a folder: the browser decides where it keeps files. */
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

/** A browser decides by itself what becomes of a closed page. */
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
  // The browser asks by itself, in its own words, once the page handles `beforeunload`.
}

export interface AvailableUpdate {
  version: string;
  /** Whether the app can install it, rather than only say where to get it. */
  installs: boolean;
  /** Whether the app opens again by itself after that. */
  reopens: boolean;
}

/** A page is always the server's version; fixture scenarios may preview the app's updates. */
export async function canUpdate(): Promise<boolean> {
  return fixtureUpdate() !== undefined;
}

export async function checkForUpdate(): Promise<AvailableUpdate | null> {
  return fixtureUpdate() ?? null;
}

export async function installUpdate(_onProgress: (percent: number) => void): Promise<void> {
  // Native only.
}

export async function switchAccount(): Promise<void> {
  // Native only: the browser origin owns the account.
}

export async function leaveAccount(): Promise<void> {
  // Native only: a browser keeps its own history.
}
