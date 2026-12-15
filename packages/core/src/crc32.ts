const table = (() => {
  const entries = new Uint32Array(256);
  for (let index = 0; index < 256; index++) {
    let value = index;
    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? 0xedb8_8320 ^ (value >>> 1) : value >>> 1;
    }
    entries[index] = value;
  }
  return entries;
})();

/**
 * The CRC-32 (ISO-HDLC, as ZIP and zlib use it) of bytes. Pass the previous result to continue it
 * over the next chunk of the same file.
 */
export function crc32(bytes: Uint8Array, previous = 0): number {
  let value = ~previous >>> 0;
  for (const byte of bytes) {
    value = table[(value ^ byte) & 0xff]! ^ (value >>> 8);
  }
  return ~value >>> 0;
}
