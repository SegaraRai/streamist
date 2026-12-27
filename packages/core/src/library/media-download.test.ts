import { expect, it } from "vite-plus/test";

import { MediaLinkPathSchema } from "../api/api.ts";
import { planMediaDownloads } from "./media-download.ts";
import type { PublicLibraryEntity } from "./public-library.ts";

const track = (id: string, trackNumber: number, sourceId: string, discNumber = 1) =>
  ({
    entityType: "track",
    id,
    title: id,
    albumId: "album",
    credits: [{ artistId: "artist", role: "primary" }],
    discNumber,
    trackNumber,
    sourceFile: { downloadPath: `https://streamist.example/media/source/${sourceId}` },
    variants: [
      { purpose: "stream", path: `/media/audio/${id}-stream` },
      { purpose: "download", path: `/media/audio/${id}-download` },
    ],
  }) as unknown as PublicLibraryEntity;

const entities = [
  { entityType: "artist", id: "artist", name: "Artist" },
  {
    entityType: "album",
    id: "album",
    title: "Album",
    credits: [{ artistId: "artist", role: "primary" }],
  },
  {
    entityType: "playlist",
    id: "playlist",
    title: "Mix",
    entries: [
      { id: "e2", trackId: "t2" },
      { id: "e1", trackId: "t1" },
    ],
  },
  track("t2", 2, "cue"),
  track("t1", 1, "cue"),
  track("t3", 1, "solo", 2),
  {
    entityType: "image",
    id: "image",
    name: "Cover",
    role: "artwork",
    owner: { type: "album", id: "album" },
    downloadPath: "/media/source/image-original",
    preview: {
      id: "image",
      width: 4096,
      height: 4096,
      sources: [
        { src: "/media/image/320", width: 320, height: 320 },
        { src: "/media/image/640", width: 640, height: 640 },
        { src: "/media/image/4096", width: 4096, height: 4096 },
      ],
    },
  },
] as unknown as PublicLibraryEntity[];

it("expands albums in disc order and shares one original between CUE tracks", () => {
  const plan = planMediaDownloads(entities, { ids: ["album"], quality: "original" });
  expect(plan.items.map((item) => [item.entityId, item.path])).toEqual([
    ["t1", "/media/source/cue"],
    ["t3", "/media/source/solo"],
  ]);
  expect(plan.missing).toEqual([]);
});

it("prefers download variants for encoded files and keeps playlist order", () => {
  const plan = planMediaDownloads(entities, { ids: ["playlist"], quality: "encoded" });
  expect(plan.items.map((item) => item.path)).toEqual([
    "/media/audio/t2-download",
    "/media/audio/t1-download",
  ]);
});

it("adds artwork on request and reports unknown IDs", () => {
  const plan = planMediaDownloads(entities, {
    ids: ["t3", "nope"],
    quality: "original",
  });
  expect(plan.missing).toEqual(["nope"]);
  const withArtwork = planMediaDownloads(entities, {
    ids: ["album"],
    quality: "original",
    includeArtwork: true,
  });
  expect(withArtwork.items.at(-1)).toMatchObject({
    entityType: "image",
    path: "/media/source/image-original",
  });
  const encodedArtwork = planMediaDownloads(entities, {
    ids: ["image"],
    quality: "encoded",
  });
  expect(encodedArtwork.items).toEqual([
    expect.objectContaining({
      entityType: "image",
      path: "/media/image/4096",
    }),
  ]);
});

it("includes album attachments when requested regardless of quality, and resolves attachments by ID", () => {
  const attachment = (id: string, name: string) =>
    ({
      entityType: "attachment",
      id,
      name,
      albumId: "album",
      sourceFile: { downloadPath: `/media/source/${id}-file` },
    }) as unknown as PublicLibraryEntity;
  const library = [...entities, attachment("log", "rip.log"), attachment("pdf", "Booklet.pdf")];
  const plan = (ids: string[], includeAttachments: boolean) =>
    planMediaDownloads(library, { ids, quality: "encoded", includeAttachments }).items.flatMap(
      (item) => (item.entityType === "attachment" ? [item.path] : []),
    );
  expect(plan(["album"], false)).toEqual([]);
  expect(plan(["album"], true)).toEqual(["/media/source/pdf-file", "/media/source/log-file"]);
  expect(plan(["log"], false)).toEqual(["/media/source/log-file"]);
});

it("accepts media paths and absolute media URLs only", () => {
  expect(MediaLinkPathSchema.parse("https://x.example/media/audio/abc?x=1")).toBe(
    "/media/audio/abc",
  );
  expect(MediaLinkPathSchema.safeParse("/media/variant/abc").success).toBe(false);
  expect(MediaLinkPathSchema.safeParse("/media/source/../secret").success).toBe(false);
});
