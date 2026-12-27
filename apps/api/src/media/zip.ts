/**
 * Streams a ZIP archive of stored (uncompressed) files whose sizes and CRC-32s are known in
 * advance. Every header is therefore written before its data and the archive's exact length is
 * known up front, so readers need no data descriptors and downloads can show their progress.
 *
 * Names are UTF-8 (general purpose bit 11). Zip64 records are written exactly where a size,
 * offset or count does not fit the classic fields, so small archives stay readable everywhere.
 */

export interface ZipEntry {
  /** The path inside the archive, with `/` between folders. */
  name: string;
  size: number;
  crc32: number;
  modifiedAt: Date;
  /** The file's bytes, which must be exactly `size` long. */
  open(): Promise<ReadableStream<Uint8Array>>;
}

export interface ZipOptions {
  /** Writes every Zip64 field, even where the classic ones fit. For tests of the Zip64 path. */
  forceZip64?: boolean;
}

export interface ZipArchive {
  /** The archive's length in bytes. */
  size: number;
  /** Writes the archive and closes the stream, or aborts it when an entry cannot be read. */
  write(stream: WritableStream<Uint8Array>): Promise<void>;
}

const MAX_32 = 0xffff_ffff;
const MAX_16 = 0xffff;
const UTF8_NAMES = 1 << 11;
const VERSION_ZIP64 = 45;
const VERSION_DEFAULT = 20;
// Made by Unix (3), as the external attributes carry Unix permissions, and APPNOTE 4.5.
const VERSION_MADE_BY = (3 << 8) | VERSION_ZIP64;
// A regular file, readable by everyone and writable by its owner.
const UNIX_FILE_ATTRIBUTES = (0o100644 << 16) >>> 0;

const encoder = new TextEncoder();

class ByteWriter {
  readonly bytes: Uint8Array;
  readonly #view: DataView;
  #offset = 0;

  constructor(length: number) {
    this.bytes = new Uint8Array(length);
    this.#view = new DataView(this.bytes.buffer);
  }

  u8(value: number) {
    this.#view.setUint8(this.#offset, value);
    this.#offset += 1;
    return this;
  }

  u16(value: number) {
    this.#view.setUint16(this.#offset, value, true);
    this.#offset += 2;
    return this;
  }

  u32(value: number) {
    this.#view.setUint32(this.#offset, value, true);
    this.#offset += 4;
    return this;
  }

  u64(value: number) {
    this.#view.setBigUint64(this.#offset, BigInt(value), true);
    this.#offset += 8;
    return this;
  }

  raw(bytes: Uint8Array) {
    this.bytes.set(bytes, this.#offset);
    this.#offset += bytes.length;
    return this;
  }

  done(): Uint8Array {
    if (this.#offset !== this.bytes.length) {
      throw new Error(
        `ZIP record is ${String(this.#offset)} bytes, not ${String(this.bytes.length)}`,
      );
    }
    return this.bytes;
  }
}

/** MS-DOS time and date fields; the format cannot hold anything before 1980. */
function dosDateTime(date: Date): { time: number; date: number } {
  if (date.getUTCFullYear() < 1980) {
    return {
      time: 0,
      date: (1 << 5) | 1,
    };
  }
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    date:
      ((Math.min(date.getUTCFullYear(), 2107) - 1980) << 9) |
      ((date.getUTCMonth() + 1) << 5) |
      date.getUTCDate(),
  };
}

/** The extended timestamp field (0x5455): the modification time in UTC, which DOS times lack. */
function timestampField(date: Date): Uint8Array {
  const seconds = Math.min(Math.max(0, Math.floor(date.getTime() / 1000)), MAX_32);
  return new ByteWriter(9).u16(0x5455).u16(5).u8(1).u32(seconds).done();
}

function zip64Field(values: number[]): Uint8Array {
  const writer = new ByteWriter(4 + values.length * 8).u16(0x0001).u16(values.length * 8);
  for (const value of values) {
    writer.u64(value);
  }
  return writer.done();
}

function concat(parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function createZip(entries: readonly ZipEntry[], options: ZipOptions = {}): ZipArchive {
  // A field holding this or more moves to the Zip64 record.
  const limit32 = options.forceZip64 ? 0 : MAX_32;
  const limit16 = options.forceZip64 ? 0 : MAX_16;
  const localHeaders: Uint8Array[] = [];
  const centralHeaders: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new Error(`Invalid size for ${entry.name}`);
    }
    if (!Number.isInteger(entry.crc32) || entry.crc32 < 0 || entry.crc32 > MAX_32) {
      throw new Error(`Invalid CRC-32 for ${entry.name}`);
    }
    const name = encoder.encode(entry.name);
    if (name.length === 0 || name.length > MAX_16) {
      throw new Error(`Invalid name length for ${entry.name}`);
    }
    const { time, date } = dosDateTime(entry.modifiedAt);
    const timestamp = timestampField(entry.modifiedAt);
    const largeSize = entry.size >= limit32;
    const largeOffset = offset >= limit32;

    // A local Zip64 field must carry both sizes.
    const localExtra = concat([
      ...(largeSize ? [zip64Field([entry.size, entry.size])] : []),
      timestamp,
    ]);
    const local = new ByteWriter(30 + name.length + localExtra.length)
      .u32(0x0403_4b50)
      .u16(largeSize ? VERSION_ZIP64 : VERSION_DEFAULT)
      .u16(UTF8_NAMES)
      .u16(0)
      .u16(time)
      .u16(date)
      .u32(entry.crc32)
      .u32(largeSize ? MAX_32 : entry.size)
      .u32(largeSize ? MAX_32 : entry.size)
      .u16(name.length)
      .u16(localExtra.length)
      .raw(name)
      .raw(localExtra)
      .done();

    // The central Zip64 field carries only the values that overflow, in this order.
    const centralZip64 = [
      ...(largeSize ? [entry.size, entry.size] : []),
      ...(largeOffset ? [offset] : []),
    ];
    const centralExtra = concat([
      ...(centralZip64.length ? [zip64Field(centralZip64)] : []),
      timestamp,
    ]);
    const central = new ByteWriter(46 + name.length + centralExtra.length)
      .u32(0x0201_4b50)
      .u16(VERSION_MADE_BY)
      .u16(centralZip64.length ? VERSION_ZIP64 : VERSION_DEFAULT)
      .u16(UTF8_NAMES)
      .u16(0)
      .u16(time)
      .u16(date)
      .u32(entry.crc32)
      .u32(largeSize ? MAX_32 : entry.size)
      .u32(largeSize ? MAX_32 : entry.size)
      .u16(name.length)
      .u16(centralExtra.length)
      .u16(0)
      .u16(0)
      .u16(0)
      .u32(UNIX_FILE_ATTRIBUTES)
      .u32(largeOffset ? MAX_32 : offset)
      .raw(name)
      .raw(centralExtra)
      .done();

    localHeaders.push(local);
    centralHeaders.push(central);
    offset += local.length + entry.size;
  }

  const directoryOffset = offset;
  const directorySize = centralHeaders.reduce((sum, header) => sum + header.length, 0);
  const manyEntries = entries.length >= limit16;
  const largeDirectory = directorySize >= limit32;
  const farDirectory = directoryOffset >= limit32;
  const end: Uint8Array[] = [];
  if (manyEntries || largeDirectory || farDirectory) {
    const recordOffset = directoryOffset + directorySize;
    end.push(
      new ByteWriter(56)
        .u32(0x0606_4b50)
        // The size of the rest of this record.
        .u64(44)
        .u16(VERSION_MADE_BY)
        .u16(VERSION_ZIP64)
        .u32(0)
        .u32(0)
        .u64(entries.length)
        .u64(entries.length)
        .u64(directorySize)
        .u64(directoryOffset)
        .done(),
      new ByteWriter(20).u32(0x0706_4b50).u32(0).u64(recordOffset).u32(1).done(),
    );
  }
  end.push(
    new ByteWriter(22)
      .u32(0x0605_4b50)
      .u16(0)
      .u16(0)
      .u16(manyEntries ? MAX_16 : entries.length)
      .u16(manyEntries ? MAX_16 : entries.length)
      .u32(largeDirectory ? MAX_32 : directorySize)
      .u32(farDirectory ? MAX_32 : directoryOffset)
      .u16(0)
      .done(),
  );
  const trailer = concat([...centralHeaders, ...end]);

  return {
    size: directoryOffset + trailer.length,
    async write(stream) {
      let writer: WritableStreamDefaultWriter<Uint8Array> | null = stream.getWriter();
      try {
        for (const [index, entry] of entries.entries()) {
          await writer.write(localHeaders[index]!);
          if (entry.size === 0) {
            continue;
          }
          const body = await entry.open();
          writer.releaseLock();
          writer = null;
          // Piping keeps the bytes out of JavaScript where the runtime allows it.
          await body.pipeTo(stream, { preventClose: true });
          writer = stream.getWriter();
        }
        await writer.write(trailer);
        await writer.close();
      } catch (error) {
        // Abort the stream on failure so a truncated archive is not delivered as complete;
        // a failed pipeTo has already aborted the stream.
        await (writer ?? stream).abort(error).catch(() => undefined);
        throw error;
      }
    },
  };
}
