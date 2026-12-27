import { describe, expect, it } from "vite-plus/test";

import { WebmAudioIndex } from "./webm-audio.ts";

const element = (id: number[], body: number[]) => [
  ...id,
  // A size of eight bytes, as the transcoder writes for its segment.
  0x01,
  ...[48, 40, 32, 24, 16, 8, 0].map((bits) => Math.floor(body.length / 2 ** bits) % 256),
  ...body,
];

const float64 = (value: number) => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value);
  return [...bytes];
};

const cluster = (milliseconds: number, packets = 20) =>
  element(
    [0x1f, 0x43, 0xb6, 0x75],
    [0xe7, 0x82, milliseconds >> 8, milliseconds & 255, 0xa3, 0x80 | packets].concat(
      Array.from({ length: packets }, () => 7),
    ),
  );

function file(durationMs = 1500.5) {
  const header = element([0x1a, 0x45, 0xdf, 0xa3], [1, 0x80]);
  const info = element(
    [0x15, 0x49, 0xa9, 0x66],
    [0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40, 0x44, 0x89, 0x88, ...float64(durationMs)],
  );
  // 6.5 ms, in nanoseconds.
  const tracks = element(
    [0x16, 0x54, 0xae, 0x6b],
    element([0xae], [0x56, 0xaa, 0x83, 0x63, 0x2e, 0xa0]),
  );
  const segment = element(
    [0x18, 0x53, 0x80, 0x67],
    [...info, ...tracks, ...cluster(0), ...cluster(1000)],
  );
  return Uint8Array.from([...header, ...segment]);
}

describe("WebM index", () => {
  it("parses the header size, timing metadata, and cluster boundaries", () => {
    const bytes = file();
    const index = new WebmAudioIndex();
    index.read(bytes);
    expect(index.durationSeconds).toBeCloseTo(1.5005);
    expect(index.codecDelaySeconds).toBeCloseTo(0.0065);
    expect(index.clusters.map(({ seconds }) => seconds)).toEqual([0, 1]);
    expect(index.headerBytes).toBe(index.clusters[0]!.start);
    expect(index.clusters[0]!.end).toBe(index.clusters[1]!.start);
    expect(index.clusters[1]!.end).toBe(bytes.length);
  });

  it("produces the same index when fed incrementally one byte at a time", () => {
    const bytes = file();
    const whole = new WebmAudioIndex();
    whole.read(bytes);
    const index = new WebmAudioIndex();
    for (let length = 1; length <= bytes.length; length++) {
      index.read(bytes.subarray(0, length));
    }
    expect(index.clusters).toEqual(whole.clusters);
    expect(index.headerBytes).toBe(whole.headerBytes);
  });

  it("finds the cluster containing a given timestamp", () => {
    const index = new WebmAudioIndex();
    index.read(file());
    expect(index.clusterAt(0.5)).toBe(0);
    expect(index.clusterAt(1)).toBe(1);
    expect(index.clusterAt(-1)).toBe(-1);
  });

  it("rejects non-WebM and zero-duration inputs", () => {
    expect(() => new WebmAudioIndex().read(new TextEncoder().encode("ID3 something"))).toThrow();
    expect(() => new WebmAudioIndex().read(file(0))).toThrow();
  });
});
