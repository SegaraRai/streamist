/** Native app storage directory configuration for offline music. */
export interface MediaFolder {
  path: string;
  /** Whether the user selected a custom directory instead of the default. */
  chosen: boolean;
  /** False when the folder's drive or mount point is currently unavailable. */
  available: boolean;
  /** Byte progress while migrating offline files to a new folder. */
  moving: {
    done: number;
    total: number;
  } | null;
}
