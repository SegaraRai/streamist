import type { PublicLibraryEntity } from "@streamist/core/library";
import {
  LibraryListRequestSchema,
  LibraryPartRequestSchema,
  ListOrderSchema,
  libraryIndexOf,
  selectLibraryPart,
  stretchOfLibrary,
} from "@streamist/core/library-part";
import { TrackIdsRequestSchema, trackIdsOfLibrary } from "@streamist/core/playback";
import { sortByNameSimilarity } from "@streamist/core/text";
import { expect, it } from "vite-plus/test";

// Generates contract snapshots of `packages/core` responses for a small fixture library.
// `crates/library` is tested against the same snapshot file. After changing responses, update
// snapshots with `-u` and review the diff.

const AT = "2024-01-01T00:00:00.000Z";

/** Deterministic pseudo-random integer generator in `[0, bound)`. */
function numbers(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 8) % bound;
  };
}

const below = numbers(5);
const pick = <T>(items: readonly T[]): T => items[below(items.length)]!;
const some = <T>(items: readonly T[], oneIn: number): T[] => items.filter(() => below(oneIn) === 0);
const many = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index));

const id = (group: number, index: number) =>
  `0298ad68-0e0${String(group)}-7000-8000-${String(index).padStart(12, "0")}`;
const day = () => new Date(Date.UTC(2020, 0, 1 + below(60))).toISOString();
const record = () => ({ revision: 1, createdAt: day(), updatedAt: day() });

const WORDS =
  "夜空 桜 風 恋 青春 記憶 学校 髙橋 スカイ さよなら Love Night-Blue AC/DC Beyoncé 7 (feat. X)".split(
    " ",
  );
const title = () => many(1 + below(3), () => pick(WORDS)).join(" ");

const tagIds = many(5, (index) => id(1, index));
const artistIds = many(12, (index) => id(2, index));
const albumIds = many(14, (index) => id(3, index));
const trackIds = many(70, (index) => id(4, index));
const playlistIds = many(9, (index) => id(5, index));

const credit = (role: string) => ({
  artistId: pick(artistIds),
  creditedAs: below(3) === 0 ? "別名 Ren" : null,
  leadingJoin: below(3) === 0 ? " & " : null,
  role,
  roleLabel: null,
});
const credits = () => [
  credit("primary"),
  ...some(["featured", "vocalist", "composer", "primary"], 4).map(credit),
];

const entities = [
  ...tagIds.map((tagId, index) => ({
    entityType: "tag",
    id: tagId,
    name: ["Live", "Two Words", "ＪＰＯＰ", "live 2", "Rain"][index],
    ...record(),
  })),
  ...artistIds.map((artistId) => ({
    entityType: "artist",
    id: artistId,
    name: title(),
    sortName: below(3) === 0 ? "ソート" : null,
    aliases: some(["Moon", "月夜"], 3),
    ...record(),
  })),
  ...albumIds.map((albumId, index) => ({
    entityType: "album",
    id: albumId,
    title: title(),
    sortTitle: below(4) === 0 ? "そーと" : null,
    releaseDate:
      below(2) === 0
        ? [
            { value: "2019-04-01", precision: "day" },
            { value: "2019-01-01", precision: "year" },
            { value: "2021-06-01", precision: "month" },
          ][index % 3]
        : null,
    credits: credits(),
    tagIds: some(tagIds, 4),
    ...record(),
  })),
  ...trackIds.map((trackId, index) => ({
    entityType: "track",
    id: trackId,
    title: title(),
    sortTitle: null,
    albumId: pick(albumIds),
    discNumber: 1 + below(2),
    trackNumber: 1 + index,
    credits: credits(),
    tagIds: some(tagIds, 5),
    ...record(),
  })),
  ...playlistIds.map((playlistId, index) => ({
    entityType: "playlist",
    id: playlistId,
    title: title(),
    entries: many(index * 2, (entry) => ({
      id: id(6, index * 100 + entry),
      trackId: pick(trackIds),
    })),
    ...record(),
  })),
  ...albumIds.map((albumId, index) => ({
    entityType: index % 2 === 0 ? "image" : "attachment",
    id: id(8, index),
    ...(index % 2 === 0 ? { owner: { type: "album", id: albumId } } : { albumId }),
    ...record(),
  })),
] as unknown as PublicLibraryEntity[];

const QUERIES = [
  "夜空",
  "よぞら",
  "たかはし",
  "がっこう love",
  "ren",
  "moon",
  "2019",
  "beyonce",
  "acdc",
  "&",
  "feat.",
  "7",
  "tag:live",
  'love tag:"two words"',
  "-tag:jpop -tag:rain",
  "tag:none",
  "桜 -tag:live",
  "",
];

const collections = [albumIds[0]!, albumIds[5]!, artistIds[0]!, artistIds[7]!, playlistIds[8]!];

const paths = [
  ...["home", "albums", "artists", "playlists", "tracks", "settings", "none"].map(
    (view) => `/library/part?view=${view}`,
  ),
  ...collections.map((each) => `/library/part?view=collection:${each}`),
  ...QUERIES.map((q) => `/library/part?${String(new URLSearchParams({ view: "search", q }))}`),
  ...["track", "album", "artist", "playlist", "album,artist,playlist", "playlist,track"].flatMap(
    (kinds) =>
      ["", "&order=recent"].map(
        (order) => `/library/list?kinds=${kinds}&offset=${String(below(12))}&limit=10${order}`,
      ),
  ),
  ...ListOrderSchema.options.flatMap((order) => [
    `/library/part?view=albums&order=${order}`,
    `/library/part?view=playlists&order=${order}`,
    `/library/list?kinds=album&order=${order}&offset=0&limit=20`,
    `/library/list?kinds=playlist,artist,album&order=${order}&offset=4&limit=20`,
    `/library/list?kinds=track&order=${order}&offset=3&limit=5`,
  ]),
  "/library/list?kinds=album&seed=2026-12-30%3Ap&offset=0&limit=12",
  "/library/list?kinds=artist%2Calbum&seed=2026-12-31%3Aq&offset=7&limit=12",
  "/library/list?kinds=album&seed=2026-12-30%3Ap&before=2020-02-10T00:00:00.000Z&offset=0&limit=12",
  "/library/list?kinds=album%2Cartist&seed=2026-12-30%3Ap&before=2020-02-10T00:00:00.000Z&skipNewest=3&offset=2&limit=12",
  ...QUERIES.map((q, index) => {
    const kinds = ["track", "artist,album", "track,playlist,artist,album"][index % 3]!;
    return `/library/list?${String(new URLSearchParams({ kinds, q, offset: String(index % 4), limit: "12" }))}`;
  }),
  ...collections.map((each) => `/library/list?kinds=track&in=${each}&offset=1&limit=8`),
  `/library/track-ids?of=library&startedAt=${AT}`,
  "/library/track-ids?of=library&startedAt=2020-01-20T00:00:00.000Z",
  ...collections.map((each, index) => {
    const of = ["album", "album", "artist", "artist", "playlist"][index]!;
    return `/library/track-ids?of=${of}&id=${each}${of === "artist" ? `&startedAt=${AT}` : ""}`;
  }),
  ...QUERIES.map((q) => `/library/track-ids?${String(new URLSearchParams({ of: "search", q }))}`),
  `/library/similar?kind=album&id=${albumIds[3]!}&limit=6`,
  `/library/similar?kind=artist&id=${artistIds[3]!}&limit=6`,
];

const sortedIds = (list: readonly { id: string }[]) => list.map((entity) => entity.id).toSorted();

interface Compared {
  kind: string;
  id: string;
  title: string;
  aliases: readonly string[];
}

function answer(path: string): object {
  const url = new URL(path, "https://streamist.test");
  const parameters = Object.fromEntries(url.searchParams);
  switch (url.pathname) {
    case "/library/part": {
      const { view, q, order } = LibraryPartRequestSchema.parse(parameters);
      const { part, selection } = selectLibraryPart(libraryIndexOf(entities), view, {
        query: q,
        order,
      });
      return {
        part,
        entities: sortedIds(
          entities.filter(
            (entity) =>
              selection.ids.has(entity.id) ||
              (entity.entityType === "image" && entity.owner.id === selection.imageOwnerId) ||
              (entity.entityType === "attachment" && entity.albumId === selection.imageOwnerId),
          ),
        ),
      };
    }
    case "/library/list": {
      const { stretch, entities: listed } = stretchOfLibrary(
        entities,
        LibraryListRequestSchema.parse(parameters),
      );
      return { ...stretch, entities: sortedIds(listed) };
    }
    case "/library/track-ids":
      return { ids: trackIdsOfLibrary(entities, TrackIdsRequestSchema.parse(parameters)).ids };
    default: {
      const others = entities.flatMap((entity): Compared[] =>
        entity.entityType === "album"
          ? [{ kind: "album", id: entity.id, title: entity.title, aliases: [] }]
          : entity.entityType === "artist"
            ? [{ kind: "artist", id: entity.id, title: entity.name, aliases: entity.aliases }]
            : [],
      );
      const subject = others.find((each) => each.id === parameters["id"])!;
      const candidates = others.filter((each) => each.kind === subject.kind && each !== subject);
      return {
        total: candidates.length,
        collections: sortByNameSimilarity(subject, candidates)
          .slice(0, Number(parameters["limit"]))
          .map((each) => ({ id: each.id, title: each.title })),
      };
    }
  }
}

it("matches native app library responses", async () => {
  const lines = [{ entities }, ...paths.map((path) => ({ path, answer: answer(path) }))].map(
    (line) => JSON.stringify(line),
  );
  await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot(
    "../../../crates/library/tests/answers.snap",
  );
});
