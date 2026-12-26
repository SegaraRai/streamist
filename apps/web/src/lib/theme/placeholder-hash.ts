/**
 * Decodes a `v1:<54-char base64url>` 40-byte Oklab DCT spatial placeholder into a CSS
 * `url(data:image/png;base64,...)` backdrop string.
 *
 * Uses frequency-domain Gaussian tapering (`SIGMA = 0.04`) and a 16x16 uncompressed PNG encoder so
 * decoding works identically during SSR and in the browser with zero `<canvas>` or GPU blur cost.
 */

const L_ORDER = 7; // 27 AC coefficients
const C_ORDER = 6; // 20 AC coefficients per chroma channel
const HASH_BYTES = 40;
const OUTPUT_SIZE = 16;
const SIGMA = 0.04;
const CHROMA_GAIN = 1.05;
const MAX_CACHE_ENTRIES = 512;

const BASE64URL_PATTERN = /^v1:([A-Za-z0-9_-]{54})$/u;

const BASE64URL_DECODE = new Int8Array(128).fill(-1);
for (let i = 0; i < 26; i++) {
  BASE64URL_DECODE[65 + i] = i; // A-Z
  BASE64URL_DECODE[97 + i] = 26 + i; // a-z
}
for (let i = 0; i < 10; i++) {
  BASE64URL_DECODE[48 + i] = 52 + i; // 0-9
}
BASE64URL_DECODE[45] = 62; // -
BASE64URL_DECODE[95] = 63; // _

const BASE64_STD = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// Precomputed 16x7 cosine table for inverse DCT at OUTPUT_SIZE.
const COS_TABLE = new Float32Array(OUTPUT_SIZE * L_ORDER);
for (let i = 0; i < OUTPUT_SIZE; i++) {
  for (let k = 0; k < L_ORDER; k++) {
    COS_TABLE[i * L_ORDER + k] = Math.cos((Math.PI / OUTPUT_SIZE) * (i + 0.5) * k);
  }
}

// Precomputed inverse DCT scale (2/4) * frequency-domain Gaussian blur taper.
function buildTaperTable(order: number): Float32Array {
  const count = (order * (order + 1)) / 2 - 1;
  const table = new Float32Array(count);
  for (let cy = 0, j = 0; cy < order; cy++) {
    for (let cx = cy === 0 ? 1 : 0; cx + cy < order; cx++, j++) {
      const dctScale = (cx > 0 ? 2 : 1) * (cy > 0 ? 2 : 1);
      table[j] = dctScale * Math.exp(-SIGMA * (cx * cx + cy * cy));
    }
  }
  return table;
}

const L_TAPER = buildTaperTable(L_ORDER);
const C_TAPER = buildTaperTable(C_ORDER);

// Standard IEEE 802.3 CRC-32 table for PNG chunks.
const CRC32_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[n] = c >>> 0;
}

const backdropCache = new Map<string, string>();

/**
 * Decodes a `v1:...` placeholder string into a CSS `url("data:image/png;base64,...")` value,
 * or returns `undefined` if the string is absent or not a recognized format.
 */
export function placeholderBackdrop(placeholder: string | null | undefined): string | undefined {
  if (!placeholder) {
    return undefined;
  }
  const cached = backdropCache.get(placeholder);
  if (cached !== undefined) {
    return cached;
  }
  const bytes = decodePlaceholderBytes(placeholder);
  if (!bytes) {
    return undefined;
  }
  const rgb = decodeOklabDctRgb(bytes);
  const png = encodeRgbPng(OUTPUT_SIZE, OUTPUT_SIZE, rgb);
  const value = `url("data:image/png;base64,${encodeBase64(png)}")`;
  if (backdropCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = backdropCache.keys().next().value;
    if (oldest !== undefined) {
      backdropCache.delete(oldest);
    }
  }
  backdropCache.set(placeholder, value);
  return value;
}

/** Decodes a `v1:<54-char base64url>` string to its raw 40 bytes, or `null` if invalid. */
export function decodePlaceholderBytes(placeholder: string): Uint8Array | null {
  const match = BASE64URL_PATTERN.exec(placeholder);
  if (!match) {
    return null;
  }
  const encoded = match[1]!;
  const out = new Uint8Array(HASH_BYTES);
  let inIdx = 0;
  let outIdx = 0;
  // 54 chars = 13 full 4-char groups (39 bytes) + 1 final 2-char group (1 byte).
  while (inIdx + 4 <= encoded.length) {
    const a = BASE64URL_DECODE[encoded.charCodeAt(inIdx++)]!;
    const b = BASE64URL_DECODE[encoded.charCodeAt(inIdx++)]!;
    const c = BASE64URL_DECODE[encoded.charCodeAt(inIdx++)]!;
    const d = BASE64URL_DECODE[encoded.charCodeAt(inIdx++)]!;
    if (a < 0 || b < 0 || c < 0 || d < 0) {
      return null;
    }
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[outIdx++] = (n >>> 16) & 0xff;
    out[outIdx++] = (n >>> 8) & 0xff;
    out[outIdx++] = n & 0xff;
  }
  const a = BASE64URL_DECODE[encoded.charCodeAt(inIdx++)]!;
  const b = BASE64URL_DECODE[encoded.charCodeAt(inIdx++)]!;
  if (a < 0 || b < 0) {
    return null;
  }
  out[outIdx] = ((a << 2) | (b >>> 4)) & 0xff;
  return out;
}

/** Decodes the 40-byte Oklab DCT payload into an `OUTPUT_SIZE x OUTPUT_SIZE` RGB buffer. */
export function decodeOklabDctRgb(bytes: Uint8Array): Uint8Array {
  const lDC = bytes[0]! / 255;
  const aDC = ((bytes[1]! / 255) * 0.8 - 0.4) * CHROMA_GAIN;
  const bDC = ((bytes[2]! / 255) * 0.8 - 0.4) * CHROMA_GAIN;
  const lScale = (bytes[3]! / 255) * 0.6;
  const aScale = (bytes[4]! / 255) * 0.3 * CHROMA_GAIN;
  const bScale = (bytes[5]! / 255) * 0.3 * CHROMA_GAIN;

  let nibble = 0;
  const unpack = (taper: Float32Array, scale: number): Float32Array => {
    const out = new Float32Array(taper.length);
    for (let i = 0; i < taper.length; i++) {
      const q = (bytes[6 + (nibble >> 1)]! >> ((nibble & 1) << 2)) & 15;
      const u = q / 7.5 - 1;
      out[i] = Math.sign(u) * u * u * scale * taper[i]!;
      nibble++;
    }
    return out;
  };

  const lAC = unpack(L_TAPER, lScale);
  const aAC = unpack(C_TAPER, aScale);
  const bAC = unpack(C_TAPER, bScale);

  const rgb = new Uint8Array(OUTPUT_SIZE * OUTPUT_SIZE * 3);
  for (let y = 0, p = 0; y < OUTPUT_SIZE; y++) {
    const yOff = y * L_ORDER;
    for (let x = 0; x < OUTPUT_SIZE; x++, p += 3) {
      const xOff = x * L_ORDER;
      let L = lDC;
      let a = aDC;
      let b = bDC;

      for (let cy = 0, j = 0; cy < L_ORDER; cy++) {
        const fy = COS_TABLE[yOff + cy]!;
        for (let cx = cy === 0 ? 1 : 0; cx + cy < L_ORDER; cx++, j++) {
          L += lAC[j]! * COS_TABLE[xOff + cx]! * fy;
        }
      }
      for (let cy = 0, j = 0; cy < C_ORDER; cy++) {
        const fy = COS_TABLE[yOff + cy]!;
        for (let cx = cy === 0 ? 1 : 0; cx + cy < C_ORDER; cx++, j++) {
          const basis = COS_TABLE[xOff + cx]! * fy;
          a += aAC[j]! * basis;
          b += bAC[j]! * basis;
        }
      }

      const lPrime = L + 0.3963377774 * a + 0.2158037573 * b;
      const mPrime = L - 0.1055613458 * a - 0.0638541728 * b;
      const sPrime = L - 0.0894841775 * a - 1.291485548 * b;
      const l3 = lPrime * lPrime * lPrime;
      const m3 = mPrime * mPrime * mPrime;
      const s3 = sPrime * sPrime * sPrime;

      rgb[p] = linearToSrgbByte(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3);
      rgb[p + 1] = linearToSrgbByte(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3);
      rgb[p + 2] = linearToSrgbByte(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3);
    }
  }
  return rgb;
}

function linearToSrgbByte(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  const srgb = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(srgb * 255);
}

/** Encodes a small 24-bit RGB raster into a valid uncompressed (stored-DEFLATE) PNG. */
function encodeRgbPng(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const rowBytes = width * 3;
  const rawLen = height * (1 + rowBytes);
  // zlib header (2) + stored-block header (5) + raw scanlines + Adler-32 (4)
  const idatData = new Uint8Array(2 + 5 + rawLen + 4);
  idatData[0] = 0x78;
  idatData[1] = 0x01;
  idatData[2] = 0x01; // BFINAL=1, BTYPE=00 (uncompressed)
  idatData[3] = rawLen & 0xff;
  idatData[4] = (rawLen >>> 8) & 0xff;
  idatData[5] = ~rawLen & 0xff;
  idatData[6] = (~rawLen >>> 8) & 0xff;

  let s1 = 1;
  let s2 = 0;
  let dst = 7;
  for (let y = 0; y < height; y++) {
    idatData[dst++] = 0; // PNG filter type 0 (None)
    s2 = (s2 + s1) % 65521;
    const srcOff = y * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const byte = rgb[srcOff + x]!;
      idatData[dst++] = byte;
      s1 = (s1 + byte) % 65521;
      s2 = (s2 + s1) % 65521;
    }
  }
  const adler = ((s2 << 16) | s1) >>> 0;
  writeU32(idatData, dst, adler);

  const ihdr = new Uint8Array(13);
  writeU32(ihdr, 0, width);
  writeU32(ihdr, 4, height);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 2; // RGB color type

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = pngChunk("IHDR", ihdr);
  const idatChunk = pngChunk("IDAT", idatData);
  const iendChunk = pngChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length,
  );
  let offset = 0;
  out.set(signature, offset);
  offset += signature.length;
  out.set(ihdrChunk, offset);
  offset += ihdrChunk.length;
  out.set(idatChunk, offset);
  offset += idatChunk.length;
  out.set(iendChunk, offset);
  return out;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeU32(chunk, 0, data.length);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) {
    crc = CRC32_TABLE[(crc ^ chunk[i]!) & 0xff]! ^ (crc >>> 8);
  }
  writeU32(chunk, 8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return chunk;
}

function writeU32(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      BASE64_STD[(n >>> 18) & 63]! +
      BASE64_STD[(n >>> 12) & 63]! +
      BASE64_STD[(n >>> 6) & 63]! +
      BASE64_STD[n & 63]!;
  }
  if (i < bytes.length) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const n = (a << 16) | (b << 8);
    out +=
      BASE64_STD[(n >>> 18) & 63]! +
      BASE64_STD[(n >>> 12) & 63]! +
      (i + 1 < bytes.length ? BASE64_STD[(n >>> 6) & 63]! : "=") +
      "=";
  }
  return out;
}
