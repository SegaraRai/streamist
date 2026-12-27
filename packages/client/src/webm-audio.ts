/**
 * Incremental parser for single-track Opus WebM files used by MSE streaming. Locates the
 * initialization segment (bytes before the first cluster) and each cluster's byte range and
 * timestamp. Matches the transcoder's 1-second independent-packet clusters
 * (crates/media/src/audio/encode/webm.rs).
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

/** Container elements to descend into; all other elements are skipped. */
const ENTERED = new Set([SEGMENT, INFO, TRACKS, TRACK_ENTRY]);

export interface WebmCluster {
  /** Timestamp of the cluster's first packet in file time (includes codec delay). */
  seconds: number;
  start: number;
  end: number;
}

interface ElementHeader {
  id: number;
  /** Byte offset where the element payload begins. */
  start: number;
  end: number;
}

/** Incremental WebM index populated as bytes arrive. */
export class WebmAudioIndex {
  /** Byte length of the header before the first cluster, or null until the first cluster is seen. */
  headerBytes: number | null = null;
  /** Audio duration in seconds excluding codec delay and end padding. */
  durationSeconds = 0;
  /** Opus pre-skip / codec delay in seconds trimmed by the decoder at the start. */
  codecDelaySeconds = 0;
  /** Complete clusters parsed so far. */
  readonly clusters: WebmCluster[] = [];

  #offset = 0;
  #secondsPerTick = 0.001;
  #durationTicks = 0;

  /** Parses newly arrived bytes from a prefix buffer `bytes`. Throws on invalid WebM input. */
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

  /** Returns the index of the last cluster starting at or before `seconds`, or -1 if none. */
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

/** Parses the EBML element header at `offset`, or returns null if incomplete. */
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
  // Strip the leading VINT length-marker bit; valid sizes fit in a JS safe integer.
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

/** Returns the byte length of the EBML VINT starting at `offset`, or null if out of bounds. */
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
