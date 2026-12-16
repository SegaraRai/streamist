/** Where the native app keeps the music saved on this device. */
export interface MediaFolder {
  path: string;
  /** Whether the user chose it. */
  chosen: boolean;
  /** Off while its drive is not there. */
  available: boolean;
  /** Bytes, while the files are being moved. */
  moving: {
    done: number;
    total: number;
  } | null;
}
