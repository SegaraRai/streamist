/**
 * Reads just enough of a WebM file with one Opus track to append it piece by piece: what comes
 * before its first cluster, and where each cluster starts. The transcoder writes one cluster per
 * second whose packets all decode on their own (crates/media/src/audio/encode/webm.rs).
 */

const SEGMENT = 0x1853_8067;
const INFO = 0x1549_a966;
const TIMESTAMP_SCALE = 0x2a_d7b1;
const DURATION = 0x4489;
const TRACKS = 0x1654_ae6b;
const TRACK_ENTRY = 0xae;
const CODEC_DELAY = 0x56aa;
const CLUSTER = 0x1f43_b675;
const CLUSTER_TIMESTAMP = 0xe7;

/** Elements whose children are read; every other one is skipped whole. */
const ENTERED = new Set([SEGMENT, INFO, TRACKS, TRACK_ENTRY]);

export interface WebmCluster {
  /** When its first packet plays, on the file's own clock, which counts the codec delay. */
  seconds: number;
  start: number;
  end: number;
}

interface ElementHeader {
  id: number;
  /** Where its content starts. */
  start: number;
  end: number;
}

/** Follows a WebM file as it arrives. Its fields hold what the bytes so far have shown. */
export class WebmAudioIndex {
  /** How many bytes come before the first cluster; null until it was reached. */
  headerBytes: number | null = null;
  /** How long the audio is without the codec's delay and padding. */
  durationSeconds = 0;
  /** What the decoder drops from the start. */
  codecDelaySeconds = 0;
  /** The clusters that have arrived whole. */
  readonly clusters: WebmCluster[] = [];

  #offset = 0;
  #secondsPerTick = 0.001;
  #durationTicks = 0;

  /** Reads on; `bytes` holds the file from its start. Throws where it is not such a file. */
  read(bytes: Uint8Array): void {
    for (;;) {
      const element = elementAt(bytes, this.#offset);
      if (!element) {
        return;
      }
      if (this.#offset === 0 && element.id !== 0x1a45_dfa3) {
        throw new TypeError("Not a WebM file");
      }
      if (ENTERED.has(element.id)) {
        this.#offset = element.start;
        continue;
      }
      if (element.id === CLUSTER && this.headerBytes === null) {
        this.headerBytes = this.#offset;
        this.durationSeconds = this.#durationTicks * this.#secondsPerTick;
        if (!(this.durationSeconds > 0)) {
          throw new TypeError("The WebM file does not say how long it is");
        }
      }
      if (element.end > bytes.length) {
        return;
      }
      this.#take(bytes, element);
      this.#offset = element.end;
    }
  }

  /** The last cluster that starts at or before `seconds`; -1 before the first. */
  clusterAt(seconds: number): number {
    return this.clusters.findLastIndex((cluster) => cluster.seconds <= seconds);
  }

  #take(bytes: Uint8Array, { id, start, end }: ElementHeader): void {
    switch (id) {
      case TIMESTAMP_SCALE:
        this.#secondsPerTick = unsigned(bytes, start, end) / 1e9;
        return;
      case DURATION: {
        const view = new DataView(bytes.buffer, bytes.byteOffset + start, end - start);
        this.#durationTicks = end - start === 4 ? view.getFloat32(0) : view.getFloat64(0);
        return;
      }
      case CODEC_DELAY:
        this.codecDelaySeconds = unsigned(bytes, start, end) / 1e9;
        return;
      case CLUSTER: {
        const timestamp = elementAt(bytes, start);
        if (timestamp?.id !== CLUSTER_TIMESTAMP) {
          throw new TypeError("A WebM cluster does not start with its time");
        }
        this.clusters.push({
          seconds: unsigned(bytes, timestamp.start, timestamp.end) * this.#secondsPerTick,
          start: this.#offset,
          end,
        });
      }
    }
  }
}

/** The element that starts at `offset`, or null while its header has not arrived. */
function elementAt(bytes: Uint8Array, offset: number): ElementHeader | null {
  const idLength = lengthAt(bytes, offset);
  if (idLength === null || offset + idLength >= bytes.length) {
    return null;
  }
  const sizeLength = lengthAt(bytes, offset + idLength);
  const start = offset + idLength + (sizeLength ?? 0);
  if (sizeLength === null || start > bytes.length) {
    return null;
  }
  // The first byte also marks the length; without the mark, any real size is a safe integer.
  const top = bytes[offset + idLength]! - 2 ** (8 - sizeLength);
  const size = top * 256 ** (sizeLength - 1) + unsigned(bytes, offset + idLength + 1, start);
  if (size === 2 ** (7 * sizeLength) - 1) {
    throw new TypeError("A WebM element does not say how long it is");
  }
  return {
    id: unsigned(bytes, offset, offset + idLength),
    start,
    end: start + size,
  };
}

/** How many bytes the variable-size integer at `offset` takes. */
function lengthAt(bytes: Uint8Array, offset: number): number | null {
  const first = bytes[offset];
  if (first === undefined) {
    return null;
  }
  if (first === 0) {
    throw new TypeError("Not a WebM element");
  }
  return Math.clz32(first) - 23;
}

function unsigned(bytes: Uint8Array, start: number, end: number): number {
  let value = 0;
  for (let index = start; index < end; index++) {
    value = value * 256 + bytes[index]!;
  }
  return value;
}
