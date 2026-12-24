import { EventPlaybackBackend, type PlaybackMedia } from "./playback-backend.ts";
import { WebmAudioIndex } from "./webm-audio.ts";

const OPUS = 'audio/webm; codecs="opus"';

/** Larger files are played by the browser itself: these are held in memory whole. */
const MAX_BYTES = 16 * 1024 * 1024;

/** How much is handed to the browser before and kept behind the playhead, in seconds. */
const AHEAD = 60;
const BEHIND = 20;

/** How long before a track ends the next one is fetched, in seconds. */
const FETCH_NEXT = 60;

/** How long a jump waits for its part of a file before the browser fetches that part itself. */
const JUMP_PATIENCE_MILLIS = 3_000;

/** Audio fades in after a jump unless the decoder hears this much before it (Opus, in seconds). */
const PRE_ROLL = 0.08;

/** How much is appended at a time, in clusters of a second. */
const APPEND_CLUSTERS = 10;

/** A file being fetched into memory. */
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

  /** The bytes of its header, or of clusters from one to before another. */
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

/** A track on the timeline that the browser plays. */
interface Placed {
  media: PlaybackMedia;
  file: TrackFile;
  /** Where the file's own clock starts; its audio starts a codec delay later. */
  offset: number;
  /** The first cluster not appended yet. */
  cluster: number;
  headerAppended: boolean;
}

const audioStart = ({ offset, file }: Placed) => offset + file.index.codecDelaySeconds;
const audioEnd = (placed: Placed) => audioStart(placed) + placed.file.index.durationSeconds;

interface Jump {
  from: "start";
  /** The position in the current track to go on from. */
  seek: number;
  /** Until when the file has time to arrive there. */
  deadline: number;
}

function jumpTo(seek: number): Jump {
  return { from: "start", seek, deadline: performance.now() + JUMP_PATIENCE_MILLIS };
}

/** One timeline of tracks that follow each other, from a `load` until the next. */
interface Timeline {
  mediaSource: MediaSource;
  url: string;
  current: Placed;
  /** The reserved track once it has its place after the current one. */
  following: Placed | null;
  /** Something the browser holds must go: all of it for a jump, or what follows the current. */
  discard: Jump | { from: "end" } | null;
  closed: boolean;
  /** Resolves when there may be something to do again. */
  woken: PromiseWithResolvers<void>;
}

/**
 * Plays through an audio element. Opus in WebM goes through Media Source Extensions, where the
 * next track is appended to the same timeline and follows without a gap; what the browser cannot
 * take that way, it plays from its address.
 */
export class HtmlPlaybackBackend extends EventPlaybackBackend {
  readonly kind = "browser" as const;

  readonly #audio = new Audio();
  #media: PlaybackMedia | null = null;
  #volume = 1;
  /** Null while the audio element plays from an address. */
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
      // Its file lives on in the new timeline.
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

  /** A page shows its metadata through the Media Session, which the player updates itself. */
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
      // Turning to the address of the same track interrupts the start, not the listener.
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
      // Falls silent there until the audio arrives.
      this.#audio.currentTime = time;
    }
    this.#wake();
  }

  async setVolume(volume: number): Promise<void> {
    this.#volume = volume;
    this.#applyVolume();
  }

  /** It fetches the reserved track by itself, and keeps none. */
  async prefetch(): Promise<void> {}

  /** The browser's controls always ask the page, through its media session. */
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
    // A track that repeats follows itself with the same file.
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

  /** Has the browser play the current track by itself, from where it is; nothing follows it. */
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
      // A failure reaches the listeners as the element's error.
      this.#audio.play().catch(() => {});
    }
  }

  /** Looks where the playhead is: into the next track, or near the end of what has arrived. */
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
        // The position is reported about four times a second, which is too coarse for the volume.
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

  /** Keeps the browser supplied for as long as the timeline lives. */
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

  /** Does one thing the timeline needs; false when there is nothing to do. */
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
        // The decoder drops the codec's delay only once, at the start of the timeline: for a
        // track that follows, the window cuts it off, as it does the padding at every end.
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
    // Nothing follows, or it cannot: the end is the end, until something is appended again.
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

/** Whether a track may go through Media Source Extensions; its file may still turn out not to. */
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

/** Waits for an operation of the buffer; a refused one rejects. */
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
  // Nothing was appended yet, or nothing from there on.
  if (!buffer.buffered.length || from >= mediaSource.duration) {
    return;
  }
  const done = finished(buffer);
  buffer.remove(from, to);
  await done;
}
