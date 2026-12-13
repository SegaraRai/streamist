import type { ClientScope } from "./api-transport";

export interface NativeOfflineDownload {
  bytes: number;
  localUrl: string;
}

/** The native host's offline files. Every call names the scope whose files it touches. */
export interface NativeOfflineBackend {
  download(
    scope: ClientScope,
    userId: string,
    trackId: string,
    sourceUrl: string,
  ): Promise<NativeOfflineDownload>;
  remove(scope: ClientScope, userId: string, trackId: string): Promise<void>;
  clear(scope: ClientScope, userId: string): Promise<void>;
}

let backend: NativeOfflineBackend | undefined;

/** Installs the platform's offline storage. It is a capability of the app, not of an account. */
export function installNativeOfflineBackend(value: NativeOfflineBackend): void {
  backend = value;
}

export function nativeOfflineBackend(): NativeOfflineBackend | undefined {
  return backend;
}
