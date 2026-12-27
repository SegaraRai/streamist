import type { PublicLibraryEntity } from "@streamist/core/library";
import { expect, it } from "vite-plus/test";

import { planArchive, safeName, type ArchiveObject } from "./archive-plan.ts";

const track = (
  id: string,
  title: string,
  fields: {
    albumId: string;
    discNumber?: number;
    trackNumber: number;
    source?: string;
  },
) =>
  ({
    entityType: "track",
    id,
    title,
    albumId: fields.albumId,
    discNumber: fields.discNumber ?? 1,
    trackNumber: fields.trackNumber,
    credits: [{ artistId: "r1", role: "primary" }],
    sourceFile: { downloadPath: `/media/source/${fields.source ?? `s-${id}`}` },
    variants: [{ purpose: "download", path: `/media/audio/v-${id}` }],
  }) as unknown as PublicLibraryEntity;

const entities = [
  { entityType: "artist", id: "r1", name: "Nacre" },
  {
    entityType: "album",
    id: "a1",
    title: "Soft Circuits",
    credits: [{ artistId: "r1", role: "primary" }],
  },
  { entityType: "album", id: "a2", title: "Disc: Two/Three", credits: [] },
  {
    entityType: "image",
    id: "i1",
    role: "artwork",
    owner: { type: "album", id: "a1" },
    downloadPath: "/media/source/cover",
    preview: {
      id: "i1",
      width: 1200,
      height: 1200,
      sources: [
        { src: "/media/image/cover-preview", width: 300, height: 300 },
        { src: "/media/image/cover-large", width: 1200, height: 1200 },
      ],
    },
  },
  {
    entityType: "playlist",
    id: "p1",
    title: "Night drive",
    entries: [{ trackId: "t2" }, { trackId: "t1" }],
  },
  track("t2", "Half-light", { albumId: "a1", trackNumber: 2 }),
  track("t1", "Signal Bloom", { albumId: "a1", trackNumber: 1 }),
  track("t3", "Side A", { albumId: "a2", discNumber: 1, trackNumber: 1, source: "cue" }),
  track("t4", "Side B", { albumId: "a2", discNumber: 2, trackNumber: 1, source: "cue" }),
  track("t5", "Opening", { albumId: "a2", discNumber: 2, trackNumber: 2 }),
] as unknown as PublicLibraryEntity[];

const resolve = (path: string): ArchiveObject | null => {
  const id = path.split("/").at(-1)!;
  if (id === "s-t5") {
    return null;
  }
  return {
    objectKey: `objects/${id}`,
    size: id.length,
    crc32: 7,
    filename: id === "cue" ? "Whole Disc.FLAC" : id.startsWith("cover") ? "art.JPG" : `${id}.flac`,
    modifiedAt: new Date(0),
  };
};

it("lays out an album as a numbered folder with its artwork", () => {
  const plan = planArchive(entities, ["a1"], "original", resolve);
  expect(plan.filename).toBe("Nacre - Soft Circuits.zip");
  expect(plan.files.map(({ name }) => name)).toEqual([
    "Nacre - Soft Circuits/01 Signal Bloom.flac",
    "Nacre - Soft Circuits/02 Half-light.flac",
    "Nacre - Soft Circuits/cover.jpg",
  ]);
  expect(plan.missing).toEqual([]);
});

it("keeps one shared file under its own name and numbers discs", () => {
  const plan = planArchive(entities, ["a2"], "original", resolve);
  expect(plan.files.map(({ name }) => name)).toEqual(["Disc_ Two_Three/Whole Disc.FLAC"]);
});

it("groups artist tracks by album and orders playlist tracks by playlist order", () => {
  expect(planArchive(entities, ["r1"], "encoded", resolve).files.map(({ name }) => name)).toEqual([
    "Nacre/Soft Circuits/01 Signal Bloom.flac",
    "Nacre/Soft Circuits/02 Half-light.flac",
    "Nacre/Soft Circuits/cover.jpg",
    "Nacre/Disc_ Two_Three/1-01 Side A.flac",
    "Nacre/Disc_ Two_Three/2-01 Side B.flac",
    "Nacre/Disc_ Two_Three/2-02 Opening.flac",
  ]);
  expect(planArchive(entities, ["p1"], "encoded", resolve).files.map(({ name }) => name)).toEqual([
    "Night drive/01 Half-light.flac",
    "Night drive/02 Signal Bloom.flac",
  ]);
});

it("names multi-item selections Streamist.zip and reports missing items", () => {
  const plan = planArchive(entities, ["t1", "t5", "missing"], "original", resolve);
  expect(plan.filename).toBe("Streamist.zip");
  expect(plan.files.map(({ name }) => name)).toEqual(["Signal Bloom.flac"]);
  expect(plan.missing).toEqual(["t5", "missing"]);
});

it("falls back to the largest variant for embedded artwork without an original file", () => {
  const embedded = entities.map((entity) =>
    entity.entityType === "image" ? { ...entity, downloadPath: null } : entity,
  );
  const plan = planArchive(embedded, ["a1"], "original", resolve);
  expect(plan.files.at(-1)).toMatchObject({
    name: "Nacre - Soft Circuits/cover.jpg",
    objectKey: "objects/cover-large",
  });
});

it("rejects files without a recorded CRC-32", () => {
  expect(() =>
    planArchive(entities, ["t1"], "original", (path) => ({ ...resolve(path)!, crc32: null })),
  ).toThrow("CRC-32");
});

it("sanitizes filenames for cross-platform filesystem compatibility", () => {
  expect(safeName('a/b\\c:d*e?f"g<h>i|j')).toBe("a_b_c_d_e_f_g_h_i_j");
  expect(safeName("  trailing dots... ")).toBe("trailing dots");
  expect(safeName("CON.flac")).toBe("_CON.flac");
  expect(safeName("..")).toBe("_");
  expect(safeName(`${"あ".repeat(200)}.flac`)).toHaveLength(120);
  expect(safeName(`${"👩‍👩‍👧".repeat(130)}.flac`).startsWith("👩‍👩‍👧")).toBe(true);
  expect(safeName("a\u0000b\u007fc")).toBe("a_b_c");
  expect(safeName(`${"あ".repeat(200)}.flac`).endsWith(".flac")).toBe(true);
});
