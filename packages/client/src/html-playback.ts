import { EventPlaybackBackend, type PlaybackMedia } from "./playback-backend.ts";
import { WebmAudioIndex } from "./webm-audio.ts";

const OPUS = 'audio/webm; codecs="opus"';

/** Maximum file size buffered in memory for MSE; larger files fall back to direct audio src. */
const MAX_BYTES = 16 * 1024 * 1024;

/** Buffer window around the playhead in seconds (buffered ahead / retained behind). */
const AHEAD = 60;
const BEHIND = 20;

/** Seconds remaining in the current track before prefetching the next track. */
const FETCH_NEXT = 60;

/** Maximum wait (ms) for buffered seek data before falling back to direct audio src. */
const JUMP_PATIENCE_MILLIS = 3_000;

/** Opus pre-roll (seconds) included before a seek target so the decoder converges without fade-in. */
const PRE_ROLL = 0.08;

/** Number of 1-second clusters appended to the SourceBuffer per batch. */
const APPEND_CLUSTERS = 10;

/** WebM audio file being fetched into memory. */
class TrackFile {
  readonly source: string;
  readonly index = new WebmAudioIndex();
  complete = false;
  failed = false;

  #bytes = new Uint8Array(0);
  #length = 0;
  readonly #abort = new AbortController();
  readonly #changed: () => void;

  constructor(source: string, changed: () => void) {
    this.source = source;
    this.#changed = changed;
    void this.#fetch();
  }

  /** Returns the WebM header bytes. */
  header(): Uint8Array<ArrayBuffer> {
    return this.#bytes.slice(0, this.index.headerBytes ?? 0);
  }

  clusters(from: number, to: number): Uint8Array<ArrayBuffer> {
    const { clusters } = this.index;
    return this.#bytes.slice(clusters[from]!.start, clusters[to - 1]!.end);
  }

  cancel(): void {
    this.failed = true;
    this.#abort.abort();
  }

  async #fetch(): Promise<void> {
    try {
      const response = await fetch(this.source, { signal: this.#abort.signal });
      const size = Number(response.headers.get("content-length"));
      if (!response.ok || !response.body || size > MAX_BYTES) {
        throw new TypeError("The audio cannot be held in memory");
      }
      this.#bytes = new Uint8Array(size || 1024 * 1024);
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        this.#add(value);
        this.#changed();
      }
      if (!this.index.clusters.length) {
        throw new TypeError("The audio is empty");
      }
      this.complete = true;
    } catch {
      this.failed = true;
      this.#abort.abort();
    }
    this.#changed();
  }

  #add(chunk: Uint8Array): void {
    const length = this.#length + chunk.length;
    if (length > MAX_BYTES) {
      throw new TypeError("The audio cannot be held in memory");
    }
    if (length > this.#bytes.length) {
      const grown = new Uint8Array(Math.max(length, this.#bytes.length * 2));
      grown.set(this.#bytes.subarray(0, this.#length));
      this.#bytes = grown;
    }
    this.#bytes.set(chunk, this.#length);
    this.#length = length;
    this.index.read(this.#bytes.subarray(0, length));
  }
}

/** A track scheduled on the active MSE timeline. */
interface Placed {
  media: PlaybackMedia;
  file: TrackFile;
  /** Timeline offset where the file's clock starts; decoded audio starts after codec delay. */
  offset: number;
  /** Index of the next cluster to append. */
  cluster: number;
  headerAppended: boolean;
}

const audioStart = ({ offset, file }: Placed) => offset + file.index.codecDelaySeconds;
const audioEnd = (placed: Placed) => audioStart(placed) + placed.file.index.durationSeconds;

interface Jump {
  from: "start";
  /** Target seek position in the current track (seconds). */
  seek: number;
  /** `performance.now()` deadline before falling back to direct audio src. */
  deadline: number;
}

function jumpTo(seek: number): Jump {
  return { from: "start", seek, deadline: performance.now() + JUMP_PATIENCE_MILLIS };
}

/** Active MediaSource timeline spanning consecutive gapless tracks between `load` calls. */
interface Timeline {
  mediaSource: MediaSource;
  url: string;
  current: Placed;
  /** Next track once scheduled on the timeline after `current`. */
  following: Placed | null;
  /** Pending SourceBuffer eviction: full reset for a seek, or trimming everything after `current`. */
  discard: Jump | { from: "end" } | null;
  closed: boolean;
  /** Resolves when the buffer feeder loop should run another step. */
  woken: PromiseWithResolvers<void>;
}

/**
 * HTML `<audio>` playback backend. Opus-in-WebM tracks stream via Media Source Extensions so the
 * next track appends to the same timeline gaplessly; unsupported or oversized tracks fall back to
 * direct URL playback.
 */
export class HtmlPlaybackBackend extends EventPlaybackBackend {
  readonly kind = "browser" as const;

  readonly #audio = new Audio();
  #media: PlaybackMedia | null = null;
  #volume = 1;
  /** Active MSE timeline, or null when playing directly from a URL. */
  #timeline: Timeline | null = null;
  #next: { media: PlaybackMedia; file: TrackFile | null } | null = null;
  #boundaryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    this.#audio.preload = "metadata";
    for (const event of ["play", "pause"] as const) {
      this.#audio.addEventListener(event, () => this.emit(event));
    }
    this.#audio.addEventListener("timeupdate", () => {
      this.#follow();
      this.emit("timeupdate");
    });
    this.#audio.addEventListener("waiting", () => this.#follow());
    this.#audio.addEventListener("ended", () => {
      this.#follow();
      this.emit("ended");
    });
    this.#audio.addEventListener("error", () => {
      if (this.#timeline) {
        this.#playFromAddress();
      } else {
        this.emit("error");
      }
    });
  }

  get source(): string | null {
    return this.#media ? absolute(this.#media.source) : null;
  }

  get positionSeconds(): number {
    if (!this.#timeline) {
      return this.#audio.currentTime;
    }
    const { current, discard } = this.#timeline;
    if (discard?.from === "start") {
      return discard.seek;
    }
    const position = this.#audio.currentTime - audioStart(current);
    return Math.max(0, Math.min(position, current.file.index.durationSeconds || position));
  }

  get paused(): boolean {
    return this.#audio.paused;
  }

  async load(media: PlaybackMedia, positionSeconds = 0): Promise<void> {
    const reserved = this.#next?.media.source === media.source ? this.#next.file : null;
    const reusable = reserved && reserved !== this.#timeline?.current.file ? reserved : null;
    if (reusable) {
      // Keep the prefetched TrackFile alive for the new timeline.
      this.#next = null;
    }
    this.#close();
    this.#media = media;
    this.#applyVolume();
    if (!canStream(media)) {
      this.#playFromAddress(positionSeconds);
      return;
    }
    const mediaSource = new MediaSource();
    const timeline: Timeline = {
      mediaSource,
      url: URL.createObjectURL(mediaSource),
      current: place(media, reusable && !reusable.failed ? reusable : this.#open(media.source)),
      following: null,
      discard: positionSeconds > 0 ? jumpTo(positionSeconds) : null,
      closed: false,
      woken: Promise.withResolvers(),
    };
    this.#timeline = timeline;
    this.#audio.src = timeline.url;
    this.#run(timeline).catch(() => {
      if (!timeline.closed) {
        this.#playFromAddress();
      }
    });
  }

  async setNext(media: PlaybackMedia | null): Promise<void> {
    const next = this.#next;
    if (next && media && next.media.source === media.source) {
      next.media = media;
      if (this.#timeline?.following) {
        this.#timeline.following.media = media;
      }
      return;
    }
    this.#dropNext();
    if (media && canStream(media)) {
      this.#next = { media, file: null };
    }
    this.#wake();
  }

  /** Updates stored metadata and replay gain; Media Session metadata is managed by the page. */
  async updateMetadata(media: PlaybackMedia): Promise<void> {
    if (this.#media?.source === media.source) {
      this.#media = media;
      this.#applyVolume();
    }
  }

  async play(): Promise<void> {
    const timeline = this.#timeline;
    const media = this.#media;
    try {
      await this.#audio.play();
    } catch (error) {
      // Falling back to direct URL playback for the same track aborts the first play(); retry once.
      if (!timeline || this.#timeline || this.#media?.source !== media?.source) {
        throw error;
      }
      await this.#audio.play();
    }
  }

  async pause(): Promise<void> {
    this.#audio.pause();
  }

  async seek(positionSeconds: number): Promise<void> {
    const timeline = this.#timeline;
    if (!timeline) {
      this.#audio.currentTime = positionSeconds;
      return;
    }
    const time = audioStart(timeline.current) + positionSeconds;
    if (timeline.discard?.from !== "start" && isBuffered(this.#audio.buffered, time)) {
      this.#audio.currentTime = time;
      return;
    }
    timeline.discard = jumpTo(positionSeconds);
    if (this.#audio.readyState > 0) {
      // Move playhead to the target time so audio stays silent until buffered data arrives.
      this.#audio.currentTime = time;
    }
    this.#wake();
  }

  async setVolume(volume: number): Promise<void> {
    this.#volume = volume;
    this.#applyVolume();
  }

  /** No-op: MSE fetches the queued next track automatically and does not cache additional files. */
  async prefetch(): Promise<void> {}

  /** No-op: browser audio elements do not expose remote system media controls. */
  async forwardControls(): Promise<void> {}

  async clear(): Promise<void> {
    this.#audio.pause();
    this.#dropNext();
    this.#close();
    this.#media = null;
    this.#audio.removeAttribute("src");
    this.#audio.load();
  }

  async dispose(): Promise<void> {
    await this.clear();
    this.listeners.clear();
  }

  #applyVolume(): void {
    this.#audio.volume = this.#volume * (this.#media?.gain ?? 1);
  }

  #open(source: string): TrackFile {
    return new TrackFile(source, () => this.#wake());
  }

  #wake(): void {
    this.#timeline?.woken.resolve();
  }

  #close(): void {
    this.#stopBoundaryTimer();
    const timeline = this.#timeline;
    this.#timeline = null;
    if (timeline) {
      timeline.closed = true;
      timeline.woken.resolve();
      timeline.current.file.cancel();
      URL.revokeObjectURL(timeline.url);
      if (this.#next) {
        this.#next.file?.cancel();
        this.#next.file = null;
      }
    }
  }

  #dropNext(): void {
    const timeline = this.#timeline;
    // A track repeating itself shares the same TrackFile as `current`.
    if (this.#next?.file !== timeline?.current.file) {
      this.#next?.file?.cancel();
    }
    this.#next = null;
    if (timeline?.following) {
      if (timeline.following.headerAppended) {
        timeline.discard ??= { from: "end" };
      }
      timeline.following = null;
    }
    this.#stopBoundaryTimer();
  }

  /** Falls back to direct URL playback for the current track without gapless continuation. */
  #playFromAddress(positionSeconds = this.positionSeconds): void {
    const media = this.#media;
    if (!media) {
      return;
    }
    const playing = !this.#audio.paused;
    this.#close();
    this.#audio.src = media.source;
    this.#audio.currentTime = positionSeconds;
    if (playing) {
      // Playback failures surface to listeners via the audio element's error event.
      this.#audio.play().catch(() => {});
    }
  }

  /** Checks playhead position to advance into `following` or fall back if buffering stalled. */
  #follow(): void {
    const timeline = this.#timeline;
    if (!timeline || timeline.discard?.from === "start") {
      return;
    }
    const { current, following } = timeline;
    const time = this.#audio.currentTime;
    if (following && time >= audioStart(following)) {
      this.#stopBoundaryTimer();
      timeline.current = following;
      timeline.following = null;
      this.#next = null;
      this.#media = following.media;
      this.#applyVolume();
      this.emit("advanced");
    } else if (following && !this.#audio.paused && this.#boundaryTimer === null) {
      const left = audioStart(following) - time;
      if (left < 1) {
        // `timeupdate` fires ~4 times/sec, which is too coarse for applying the next track's gain.
        this.#boundaryTimer = setTimeout(() => {
          this.#boundaryTimer = null;
          this.#follow();
        }, left * 1000);
      }
    }
    if (current.file.failed && !following && !isBuffered(this.#audio.buffered, time + 1)) {
      this.#playFromAddress();
      return;
    }
    this.#wake();
  }

  #stopBoundaryTimer(): void {
    if (this.#boundaryTimer !== null) {
      clearTimeout(this.#boundaryTimer);
      this.#boundaryTimer = null;
    }
  }

  /** Drives the SourceBuffer feeder loop for the lifetime of `timeline`. */
  async #run(timeline: Timeline): Promise<void> {
    const { mediaSource } = timeline;
    await once(mediaSource, "sourceopen");
    if (timeline.closed) {
      return;
    }
    const buffer = mediaSource.addSourceBuffer(OPUS);
    while (!timeline.closed) {
      timeline.woken = Promise.withResolvers();
      if (!(await this.#step(timeline, buffer)) && !timeline.closed) {
        await timeline.woken.promise;
      }
    }
  }

  /** Executes one SourceBuffer maintenance or append step; returns false when idle. */
  async #step(timeline: Timeline, buffer: SourceBuffer): Promise<boolean> {
    const { current, discard } = timeline;
    if (current.file.index.headerBytes === null) {
      if (current.file.failed) {
        throw new TypeError("The audio cannot be streamed");
      }
      return false;
    }
    if (discard?.from === "start") {
      return this.#jump(timeline, buffer, discard);
    }
    if (discard) {
      timeline.discard = null;
      await remove(timeline, buffer, audioEnd(current));
      return true;
    }
    const time = this.#audio.currentTime;
    const buffered = this.#audio.buffered;
    if (buffered.length && buffered.start(0) < time - 2 * BEHIND) {
      await remove(timeline, buffer, 0, time - BEHIND);
      return true;
    }
    return this.#append(timeline, buffer);
  }

  async #jump(timeline: Timeline, buffer: SourceBuffer, jump: Jump): Promise<boolean> {
    const { current } = timeline;
    const { index, complete, failed } = current.file;
    if (!complete && (index.clusters.at(-1)?.seconds ?? 0) <= jump.seek) {
      const patience = jump.deadline - performance.now();
      if (failed || patience <= 0) {
        this.#playFromAddress(jump.seek);
      } else {
        setTimeout(() => timeline.woken.resolve(), patience);
      }
      return false;
    }
    timeline.following = null;
    await remove(timeline, buffer, 0);
    if (timeline.closed) {
      return false;
    }
    current.headerAppended = false;
    current.cluster = Math.max(0, index.clusterAt(jump.seek - PRE_ROLL));
    if (timeline.discard === jump) {
      this.#audio.currentTime = audioStart(current) + jump.seek;
      timeline.discard = null;
    }
    return true;
  }

  async #append(timeline: Timeline, buffer: SourceBuffer): Promise<boolean> {
    const { mediaSource, current } = timeline;
    const placed = timeline.following ?? current;
    const { file } = placed;
    const { clusters } = file.index;
    if (placed.cluster < clusters.length) {
      const from = placed.offset + clusters[placed.cluster]!.seconds;
      if (from > this.#audio.currentTime + AHEAD) {
        return false;
      }
      const to = Math.min(clusters.length, placed.cluster + APPEND_CLUSTERS);
      if (!placed.headerAppended) {
        // The decoder strips codec delay only once at timeline start; for subsequent tracks,
        // `appendWindowStart`/`appendWindowEnd` trim both codec delay and end padding.
        buffer.appendWindowStart = 0;
        buffer.appendWindowEnd = audioEnd(placed);
        buffer.appendWindowStart = placed.offset === 0 ? 0 : audioStart(placed);
        buffer.timestampOffset = placed.offset;
        placed.headerAppended = true;
        await append(buffer, file.header());
      }
      if (timeline.closed || timeline.discard) {
        return true;
      }
      const start = placed.cluster;
      placed.cluster = to;
      await append(buffer, file.clusters(start, to));
      return true;
    }
    if (!file.complete || timeline.following) {
      return false;
    }
    const next = this.#next;
    if (next && !next.file) {
      if (audioEnd(current) - this.#audio.currentTime > FETCH_NEXT) {
        return false;
      }
      next.file =
        next.media.source === current.media.source ? current.file : this.#open(next.media.source);
    }
    if (next?.file && !next.file.failed) {
      if (next.file.index.headerBytes === null) {
        return false;
      }
      timeline.following = place(next.media, next.file, audioEnd(current));
      return true;
    }
    // No streamable next track is queued; signal end-of-stream until another track is appended.
    if (mediaSource.readyState === "open") {
      mediaSource.endOfStream();
    }
    return false;
  }
}

function place(media: PlaybackMedia, file: TrackFile, previousEnd?: number): Placed {
  return {
    media,
    file,
    offset: previousEnd === undefined ? 0 : previousEnd - file.index.codecDelaySeconds,
    cluster: 0,
    headerAppended: false,
  };
}

function absolute(source: string): string {
  return new URL(source, location.href).href;
}

/** Returns true if a track is eligible for MSE streaming (its file may still fail at runtime). */
function canStream({ mediaType, byteSize }: PlaybackMedia): boolean {
  return (
    typeof MediaSource !== "undefined" &&
    MediaSource.isTypeSupported(OPUS) &&
    (!mediaType || /^audio\/webm\b/iu.test(mediaType)) &&
    (byteSize ?? 0) <= MAX_BYTES
  );
}

function isBuffered(buffered: TimeRanges, time: number): boolean {
  for (let index = 0; index < buffered.length; index++) {
    if (buffered.start(index) <= time && time < buffered.end(index)) {
      return true;
    }
  }
  return false;
}

function once(target: EventTarget, name: string): Promise<void> {
  return new Promise((resolve) => {
    target.addEventListener(name, () => resolve(), { once: true });
  });
}

/** Waits for the current SourceBuffer operation to finish, rejecting on error. */
function finished(buffer: SourceBuffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = () => reject(new TypeError("The browser refused the audio"));
    buffer.addEventListener("error", failed, { once: true });
    buffer.addEventListener(
      "updateend",
      () => {
        buffer.removeEventListener("error", failed);
        resolve();
      },
      { once: true },
    );
  });
}

async function append(buffer: SourceBuffer, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
  const done = finished(buffer);
  buffer.appendBuffer(bytes);
  await done;
}

async function remove(
  { mediaSource }: Timeline,
  buffer: SourceBuffer,
  from: number,
  to = Infinity,
): Promise<void> {
  // Nothing buffered yet, or `from` is already past the end of the timeline.
  if (!buffer.buffered.length || from >= mediaSource.duration) {
    return;
  }
  const done = finished(buffer);
  buffer.remove(from, to);
  await done;
}
