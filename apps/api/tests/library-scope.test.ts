import { randomUUIDv7 } from "node:crypto";

import {
  CREDIT_ROLES,
  artistNameKey,
  collectionTrackIds,
  planMediaDownloads,
  type PublicLibraryEntity,
  type VisibilityPreviewRequest,
} from "@streamist/core/library";
import {
  ListOrderSchema,
  contextTracksOf,
  libraryIndexOf,
  partOfLibrary,
  stretchOfLibrary,
  type LibraryListRequest,
  type LibraryPart,
  type LibraryView,
} from "@streamist/core/library-part";
import {
  packIds,
  playerLibraryOf,
  referencedContextTrackIds,
  trackIdsOfLibrary,
  unpackIds,
  type PlaybackContext,
  type TrackIdsRequest,
} from "@streamist/core/playback";
import type { TrackId } from "@streamist/core/primitives";
import { sortByNameSimilarity } from "@streamist/core/text";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { entitiesWithContents, listEntities, scopedEntities } from "../src/library/contents.ts";
import { canAccessMedia } from "../src/library/media.ts";
import {
  artistsNamed,
  contextTrackIds,
  entitiesAround,
  entitiesWithNames,
  libraryPart,
  libraryStretch,
  playerLibrary,
  similarCollections,
  trackIds as listTrackIds,
} from "../src/library/parts.ts";
import { profileRules } from "../src/library/profiles.ts";
import { LibraryScope } from "../src/library/scope.ts";
import { searchResults, tracksMatching } from "../src/library/search.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { visibilityPreview } from "../src/library/visibility-preview.ts";
import { audioAnalysis, createTrack, data, openLibrary } from "./library-fixtures.ts";
import { projectedLibrary } from "./whole-library.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const WORDS =
  "夜空 桜 恋 記憶 東京 ドリーム どりーむ Love love Night Blue Café 花-火 99 7 ver. Remix".split(
    " ",
  );

/** Deterministic PRNG for repeatable test fixtures. */
function numbers(seed: number) {
  let state = seed;
  return (bound: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % bound;
  };
}

/** A library of random names, credits in every role, tags on albums and tracks, and playlists. */
async function randomLibrary() {
  const below = numbers(7);
  const pick = <T>(items: readonly T[]) => items[below(items.length)]!;
  const some = <T>(items: readonly T[], most: number) => [
    ...new Set(Array.from({ length: below(most + 1) }, () => pick(items))),
  ];
  const name = () => Array.from({ length: 1 + below(3) }, () => pick(WORDS)).join(" ");
  const ids = (length: number) => Array.from({ length }, () => randomUUIDv7());

  const { library } = await openLibrary({
    env: { MEDIA: { head: async () => ({ size: 1 }) } } as unknown as Partial<Env>,
  });
  const userId = randomUUIDv7();
  const at = (day: number) => new Date(Date.UTC(2024, 0, 1 + day)).toISOString();
  const record = { userId, revision: 0, createdAt: at(0), updatedAt: at(0) };
  const artists = ids(40);
  const tags = ids(6);
  const albums = ids(60);
  const tracks: string[] = [];
  const credits = () => {
    const [first, ...others] = [pick(artists), ...some(artists, 3)];
    return [
      { artistId: first, role: "primary" },
      ...others.map((artistId) => ({
        artistId,
        role: pick(CREDIT_ROLES),
        ...(below(3) === 0 && { creditedAs: name() }),
      })),
    ];
  };
  const object = () => ({
    objectKey: `users/${userId}/${randomUUIDv7()}`,
    byteSize: 1,
    sha256: "a".repeat(64),
    crc32: 1,
  });
  const file = (
    id: string,
    sourceId: string,
    kind: string,
    filename: string,
    mediaType: string,
  ) => ({
    entityType: "sourceFile",
    id,
    sourceId,
    kind,
    filename,
    mediaType,
    ...object(),
    ...record,
  });
  const entities: object[] = [
    ...artists.map((id) => ({
      entityType: "artist",
      id,
      name: name(),
      sortName: below(3) === 0 ? name() : null,
      aliases: below(3) === 0 ? [name()] : [],
      ...record,
    })),
    ...tags.map((id, index) => ({
      entityType: "tag",
      id,
      name: ["Live", "ＢＧＭ", "two words", "a", "b", "c"][index],
      ...record,
    })),
  ];
  const trackAnalyses: object[] = [];
  for (const [index, albumId] of albums.entries()) {
    const sourceId = randomUUIDv7();
    entities.push(
      { entityType: "source", id: sourceId, kind: "migration", ...record },
      {
        entityType: "album",
        id: albumId,
        title: name(),
        sortTitle: below(4) === 0 ? name() : null,
        releaseDate: [
          { value: "1999-01-01", precision: "year" },
          { value: "1999-01-01", precision: "day" },
          { value: "2003-05-01", precision: "month" },
          null,
          null,
        ][below(5)],
        credits: credits(),
        tagIds: some(tags, 2),
        ...record,
        createdAt: at(below(30)),
      },
    );
    for (const ownerId of below(2) === 0 ? [albumId] : []) {
      const imageId = randomUUIDv7();
      const fileId = randomUUIDv7();
      entities.push(
        file(fileId, sourceId, "image", "cover.jpg", "image/jpeg"),
        {
          entityType: "image",
          id: imageId,
          name: "cover.jpg",
          owner: { type: "album", id: ownerId },
          role: "artwork",
          sourceFileId: fileId,
          width: 80,
          height: 80,
          palette: {
            algorithm: "oklab-kmeans-v1",
            dominant: "#000000",
            accent: "#000000",
            swatches: [
              { hex: "#000000", population: 1, x: 0, y: 0, lightness: 0, chroma: 0, hue: 0 },
            ],
          },
          ...record,
        },
        {
          entityType: "imageVariant",
          id: randomUUIDv7(),
          imageId,
          purpose: "artwork",
          format: "avif",
          mediaType: "image/avif",
          width: 80,
          height: 80,
          ...object(),
          ...record,
        },
      );
    }
    if (index % 5 === 0) {
      const fileId = randomUUIDv7();
      entities.push(file(fileId, sourceId, "supplemental", "rip.log", "text/plain"), {
        entityType: "attachment",
        id: randomUUIDv7(),
        name: "rip.log",
        albumId,
        sourceFileId: fileId,
        ...record,
      });
    }
    for (let trackNumber = 1; trackNumber <= below(8); trackNumber += 1) {
      const id = randomUUIDv7();
      const fileId = randomUUIDv7();
      tracks.push(id);
      entities.push(
        file(fileId, sourceId, "audio", "track.flac", "audio/flac"),
        {
          entityType: "track",
          id,
          title: name(),
          sortTitle: below(5) === 0 ? name() : null,
          albumId,
          credits: credits(),
          tagIds: some(tags, 1),
          sourceFileId: fileId,
          discNumber: 1 + below(2),
          trackNumber,
          durationMs: 1_000,
          ...record,
          createdAt: at(below(30)),
        },
        {
          entityType: "audioVariant",
          id: randomUUIDv7(),
          trackId: id,
          purpose: "stream",
          format: "opus",
          mediaType: "audio/webm; codecs=opus",
          durationMs: 1_000,
          ...object(),
          ...record,
        },
      );
      trackAnalyses.push({ trackId: id, analysis: audioAnalysis() });
    }
  }
  const playlists = ids(8);
  entities.push(
    ...playlists.map((id) => ({
      entityType: "playlist",
      id,
      title: name(),
      entries: Array.from({ length: below(30) }, () => ({
        id: randomUUIDv7(),
        trackId: pick(tracks),
      })),
      ...record,
    })),
  );
  for (let start = 0; start < entities.length; start += 500) {
    // Insert tracks after their referenced entities, and analyses before their tracks.
    const batch = { entities: entities.slice(start, start + 500), trackAnalyses: [] as object[] };
    const inBatch = new Set(batch.entities.map((entity) => (entity as { id: string }).id));
    batch.trackAnalyses = trackAnalyses.filter((analysis) =>
      inBatch.has((analysis as { trackId: string }).trackId),
    );
    data(await library.importLibraryBatch({ batchId: String(start), userId, batch }));
  }

  const owner: LibraryCaller = { userId, ownerName: "Owner", profileId: null, mediaOrigin: null };
  const callers = [owner];
  for (let index = 0; index < 6; index += 1) {
    const { id: profileId } = data(
      library.createProfile(owner, {
        name: `Profile ${String(index)}`,
        defaultVisibility: index % 2 === 0 ? "visible" : "hidden",
      }),
    );
    const rules = Object.entries({ album: albums, track: tracks, playlist: playlists, tag: tags })
      .flatMap(([subjectType, subjects]) =>
        subjects.map((subjectId) => ({ subjectType, subjectId })),
      )
      .filter(() => below(6) === 0)
      .map((rule) => ({ ...rule, effect: below(2) === 0 ? "include" : "exclude" }));
    data(library.changeProfile(profileId, { type: "replaceRules", body: { rules } }));
    callers.push({ ...owner, profileId });
  }
  return { library, callers, albums, artists, playlists, tracks };
}

let made: Awaited<ReturnType<typeof randomLibrary>>;
beforeAll(async () => {
  made = await randomLibrary();
});
afterAll(() => {
  vi.restoreAllMocks();
});

/** Pairs each profile scope with its in-memory library reference for parity testing. */
const eachProfile = () =>
  made.callers.map((caller) => {
    const scope = new LibraryScope(made.library, caller);
    return { caller, scope, entities: projectedLibrary(made.library, scope.profile) };
  });

const byId = (entities: readonly PublicLibraryEntity[]) =>
  entities.toSorted((left, right) => (left.id < right.id ? -1 : 1));

const QUERIES = [
  "love",
  "LOVE night",
  "夜空",
  "よぞら",
  "とうきょう love",
  "どりーむ",
  "cafe",
  "花火",
  "-",
  "7",
  "1999",
  "feat.",
  "tag:live",
  "tag:bgm love",
  'tag:"two words" -tag:live',
  "-tag:a",
  "tag:unknown",
  "",
  "nothing like it",
];

it("matches in-memory page selection for every view", { timeout: 30_000 }, () => {
  const { albums, artists, playlists, tracks } = made;
  const views: [LibraryView, object?][] = [
    ["home", { recent: tracks.slice(10, 30) }],
    ["albums"],
    ...ListOrderSchema.options.flatMap((order): [LibraryView, object][] => [
      ["albums", { order }],
      ["playlists", { order }],
    ]),
    ["artists"],
    ["playlists"],
    ["tracks"],
    ["settings"],
    ["none"],
    ...QUERIES.map((query): [LibraryView, object] => ["search", { query }]),
    ...[...albums.slice(0, 15), ...artists.slice(0, 15), ...playlists, randomUUIDv7()].map(
      (id): [LibraryView] => [`collection:${id}`],
    ),
  ];
  for (const { scope, entities } of eachProfile()) {
    for (const [view, options] of views) {
      const expected = partOfLibrary(entities, view, options);
      const shown = libraryPart(scope, view, options);
      const name = `${scope.profile.name} ${view} ${JSON.stringify(options ?? {})}`;
      expect({ name, part: shown.part }).toEqual({
        name,
        part: expected.part satisfies LibraryPart,
      });
      expect({ name, entities: byId(shown.entities) }).toEqual({
        name,
        entities: byId(expected.entities),
      });
    }
  }
});

it("matches in-memory pagination for lists and search results", { timeout: 30_000 }, () => {
  const requests: LibraryListRequest[] = [
    ...(["album", "artist", "playlist", "track"] as const).flatMap((kind) =>
      [0, 5, 1_000].map((offset) => ({ kinds: [kind], offset, limit: 20 })),
    ),
    { kinds: ["album"], seed: "2026-12-30:p", offset: 0, limit: 12 },
    { kinds: ["artist", "album"], seed: "2026-12-31:p", offset: 9, limit: 20 },
    ...[0, 3, 100].map((skipNewest) => ({
      kinds: ["album", "artist"] as const,
      seed: "2026-12-31:p",
      before: "2024-01-20T00:00:00.000Z",
      skipNewest,
      offset: 4,
      limit: 50,
    })),
    ...QUERIES.flatMap((q) => [
      { kinds: ["track"], q, offset: 3, limit: 10 } as const,
      { kinds: ["album", "artist", "playlist"], q, offset: 0, limit: 10 } as const,
      { kinds: ["album", "artist", "playlist"], q, offset: 8, limit: 10 } as const,
    ]),
  ];
  const { albums, artists, playlists } = made;
  for (const id of [...albums.slice(0, 5), ...artists.slice(0, 5), ...playlists, randomUUIDv7()]) {
    requests.push(
      { kinds: ["track"], in: id, offset: 0, limit: 5 },
      { kinds: ["track"], in: id, offset: 4, limit: 50 },
    );
  }
  for (const order of ListOrderSchema.options) {
    for (const kind of ["album", "artist", "playlist", "track"] as const) {
      requests.push({
        kinds: [kind],
        order,
        offset: 2,
        limit: 10,
      });
    }
    requests.push(
      { kinds: ["album"], order, offset: 0, limit: 500 },
      { kinds: ["album"], order, offset: 1_000, limit: 5 },
      { kinds: ["artist", "album"], order, offset: 7, limit: 20 },
    );
  }
  for (const { scope, entities } of eachProfile()) {
    for (const request of requests) {
      const expected = stretchOfLibrary(entities, request);
      const read = libraryStretch(scope, request);
      expect({ request, stretch: read.stretch }).toEqual({ request, stretch: expected.stretch });
      expect({ request, entities: byId(read.entities) }).toEqual({
        request,
        entities: byId(expected.entities),
      });
    }
  }
});

it("resolves playback target track lists matching in-memory behavior", { timeout: 30_000 }, () => {
  const { albums, artists, playlists } = made;
  const startedAt = "2024-01-15T00:00:00.000Z";
  const requests: TrackIdsRequest[] = [
    { of: "library", startedAt },
    ...[...artists, randomUUIDv7()].map((id) => ({ of: "artist", id, startedAt }) as const),
    ...[...albums, randomUUIDv7()].map((id) => ({ of: "album", id }) as const),
    ...playlists.map((id) => ({ of: "playlist", id }) as const),
    ...QUERIES.map((q) => ({ of: "search", q }) as const),
  ];
  for (const { scope, entities } of eachProfile()) {
    for (const request of requests) {
      const { ids } = listTrackIds(scope, request);
      expect({ request, ids }).toEqual({
        request,
        ids: trackIdsOfLibrary(entities, request).ids,
      });
      expect(unpackIds(packIds(ids))).toEqual(ids);
    }
    // Without a start, no track is newer than it.
    expect(listTrackIds(scope, { of: "library" }).ids).toEqual(
      trackIdsOfLibrary(entities, { of: "library" }).ids,
    );
  }
});

it("finds similar names and referenced entities", () => {
  const { albums, artists, playlists, tracks } = made;
  for (const { scope, entities } of eachProfile()) {
    const held = new Map(entities.map((entity) => [entity.id as string, entity]));
    for (const [kind, ids] of Object.entries({ album: albums, artist: artists })) {
      const id = ids.find((each) => held.has(each))!;
      const views = byId(entities).flatMap((entity) =>
        entity.entityType !== kind
          ? []
          : [
              entity.entityType === "artist"
                ? { id: entity.id, title: entity.name, aliases: entity.aliases }
                : { id: entity.id, title: (entity as { title: string }).title, aliases: [] },
            ],
      );
      const { total, collections } = similarCollections(scope, {
        kind: kind as "album",
        id,
        limit: 5,
      });
      expect(total).toBe(views.length - 1);
      const expected = sortByNameSimilarity(
        views.find((view) => view.id === id)!,
        views.filter((view) => view.id !== id),
      );
      expect(collections.map(({ title }) => title)).toEqual(
        expected.slice(0, 5).map(({ title }) => title),
      );
    }
    const artistNames = entities.flatMap((entity) =>
      entity.entityType === "artist"
        ? [{ ...entity, names: [entity.name, ...entity.aliases] }]
        : [],
    );
    const wanted = artistNames.slice(0, 3).map(({ names }) => names.at(-1)!);
    const keys = new Set(wanted.map(artistNameKey));
    expect(artistsNamed(scope, wanted).map(({ id, credits }) => ({ id, credits }))).toEqual(
      artistNames
        .filter(({ names }) => names.some((name) => keys.has(artistNameKey(name))))
        .map(({ id }) => ({
          id,
          credits: entities.filter(
            (entity) =>
              (entity.entityType === "album" || entity.entityType === "track") &&
              entity.credits.some((credit) => credit.artistId === id),
          ).length,
        }))
        .toSorted((left, right) => (left.id < right.id ? -1 : 1)),
    );
    const asked = [...tracks.slice(0, 5), albums[7]!, playlists[0]!, artists[3]!, randomUUIDv7()];
    const named = new Set<string>(asked);
    for (const entity of entities) {
      if (entity.entityType === "track" && asked.includes(entity.id)) {
        named.add(entity.albumId);
      }
    }
    for (const id of named) {
      const entity = held.get(id);
      if (entity?.entityType === "track" || entity?.entityType === "album") {
        for (const other of [...entity.tagIds, ...entity.credits.map((each) => each.artistId)]) {
          named.add(other);
        }
      }
    }
    expect(byId(entitiesWithNames(scope, asked))).toEqual(
      byId(entities.filter(({ id }) => named.has(id))),
    );
  }
});

it("loads related entities for a set of tracks", () => {
  const { tracks } = made;
  const saved = tracks.slice(0, 12);
  for (const { scope, entities } of eachProfile()) {
    const held = new Set(entities.map(({ id }) => id as string));
    const around = entitiesAround(scope, saved);
    const playlists = entities.filter(
      (entity) =>
        entity.entityType === "playlist" &&
        entity.entries.some(({ trackId }) => saved.includes(trackId) && held.has(trackId)),
    );
    expect(byId(around)).toEqual(
      byId(entitiesWithNames(scope, [...saved, ...playlists.map(({ id }) => id)])),
    );
    expect(around.filter(({ entityType }) => entityType === "playlist")).toHaveLength(
      playlists.length,
    );
  }
});

it("visibility preview matches actual profile visibility once saved", { timeout: 30_000 }, () => {
  const [owner, ...managed] = eachProfile();
  const kinds = { album: "album", track: "track", playlist: "playlist" } as const;
  for (const { scope, entities } of managed) {
    const { defaultVisibility } = scope.profile;
    const rules = profileRules(made.library, scope.profile.id).map(
      ({ subjectType, subjectId, effect }) => ({
        subjectType,
        subjectId,
        effect,
      }),
    ) as VisibilityPreviewRequest["rules"];
    for (const type of Object.values(kinds)) {
      const request = {
        defaultVisibility,
        rules,
        type,
        orderedBy: scope.profile.id,
        offset: 0,
        limit: 200,
      };
      const all = visibilityPreview(owner!.scope, request);
      const visible = visibilityPreview(owner!.scope, {
        ...request,
        only: "visible",
      });
      const expected = entities
        .filter(({ entityType }) => entityType === type)
        .map(({ id }) => id as string);
      expect(visible.items.map(({ id }) => id).toSorted()).toEqual(expected.toSorted());
      expect(all.visible).toBe(expected.length);
      expect(all.total).toBe(all.counts[type]);
      // Saved rules' current visibility is included first.
      expect(all.items.slice(0, expected.length).every((item) => item.visible)).toBe(true);
      const overrides = visibilityPreview(owner!.scope, {
        ...request,
        only: "override",
      });
      expect(overrides.total).toBe(rules.filter(({ subjectType }) => subjectType === type).length);
      const found = visibilityPreview(owner!.scope, {
        ...request,
        q: "love",
      });
      expect(found.total).toBe(
        searchResults(owner!.scope, "love", {
          kind: type,
          offset: 0,
          limit: 1,
        }).total,
      );
      expect(found.entities.length).toBeGreaterThan(0);
    }
  }
});

it("lists search results by rank, page by page", { timeout: 30_000 }, () => {
  for (const { scope } of eachProfile()) {
    for (const query of QUERIES) {
      const all = searchResults(scope, query, {
        offset: 0,
        limit: 1_000,
      });
      expect(all.results).toHaveLength(all.total);
      const pages = [0, 7, 14].flatMap(
        (offset) =>
          searchResults(scope, query, {
            offset,
            limit: 7,
          }).results,
      );
      expect(pages).toEqual(all.results.slice(0, 21));
      expect(searchResults(scope, query, { kind: "track", offset: 0, limit: 1_000 }).total).toBe(
        all.results.filter(({ kind }) => kind === "track").length,
      );
    }
  }
});

it("finds the tracks to edit by width and case only, within one name", () => {
  const { scope, entities } = eachProfile()[0]!;
  const titles = new Map(
    entities.flatMap((entity) => (entity.entityType === "track" ? [[entity.id, entity]] : [])),
  );
  const { trackIds, total } = tracksMatching(scope, "ＬＯＶＥ", 1_000);
  expect(total).toBe(trackIds.length);
  const names = new Map(
    entities.flatMap((entity) =>
      entity.entityType === "artist" ? [[entity.id, [entity.name, ...entity.aliases]]] : [],
    ),
  );
  const expected = [...titles.values()].filter((track) =>
    [
      track.title,
      ...track.credits.flatMap(({ creditedAs, artistId }) => [
        creditedAs ?? "",
        ...names.get(artistId)!,
      ]),
    ].some((name) => name.toLowerCase().includes("love")),
  );
  expect(trackIds.toSorted()).toEqual(expected.map(({ id }) => id).toSorted());
  // Search uses kanji readings and strips diacritics; batch edits must not.
  expect(tracksMatching(scope, "よぞら", 10).total).toBe(0);
  expect(tracksMatching(scope, "cafe", 10).total).toBe(0);
  expect(tracksMatching(scope, "", 10).total).toBe(0);
  expect(tracksMatching(scope, "love", 2)).toMatchObject({ total: expected.length });
});

it("resolves playback contexts as devices do", () => {
  const { artists, tracks } = made;
  for (const { scope, entities } of eachProfile()) {
    const index = libraryIndexOf(entities);
    const contexts: PlaybackContext[] = [
      { kind: "library", id: null },
      { kind: "tag", id: null },
      ...artists.map((id): PlaybackContext => ({ kind: "artist", id })),
    ];
    // Test boundary timestamps at and just before track creation.
    for (const startedAt of ["2024-01-15T00:00:00.000Z", "2024-01-14T23:59:59.999Z"]) {
      for (const context of contexts) {
        expect(contextTrackIds(scope, context, startedAt)).toEqual(
          referencedContextTrackIds(contextTracksOf(index), context, startedAt),
        );
      }
    }
    const asked = [...tracks, randomUUIDv7()] as TrackId[];
    const held = playerLibraryOf(index).tracks(asked);
    expect(playerLibrary(scope).tracks(asked)).toEqual(held);
  }
});

it(
  "loads collections with all related entities required for downloads",
  { timeout: 30_000 },
  () => {
    const { albums, artists, playlists } = made;
    for (const { scope, entities } of eachProfile()) {
      for (const id of [...albums, ...artists, ...playlists]) {
        const contents = entitiesWithContents(scope, [id]);
        const selection = {
          ids: [id],
          quality: "original",
          includeArtwork: true,
          includeAttachments: true,
        } as const;
        expect(planMediaDownloads(contents, selection)).toEqual(
          planMediaDownloads(entities, selection),
        );
        for (const kind of ["album", "artist"] as const) {
          expect(collectionTrackIds(contents, kind, id).toSorted()).toEqual(
            collectionTrackIds(entities, kind, id).toSorted(),
          );
        }
      }
    }
  },
);

it("reads and lists only entities visible to the profile", () => {
  for (const { scope, entities } of eachProfile()) {
    const all = projectedLibrary(made.library, eachProfile()[0]!.scope.profile);
    expect(
      byId(
        scopedEntities(
          scope,
          all.map(({ id }) => id),
        ),
      ),
    ).toEqual(byId(entities));
    for (const type of ["album", "artist", "playlist", "tag"] as const) {
      const listed: PublicLibraryEntity[] = [];
      let after: string | undefined;
      do {
        const page = listEntities(scope, type, after);
        listed.push(...page.entities);
        after = page.next ?? undefined;
      } while (after);
      expect(listed).toEqual(byId(entities.filter(({ entityType }) => entityType === type)));
    }
  }
});

it("serves media files only for entities visible to the profile", () => {
  const paths = (entities: readonly PublicLibraryEntity[]) =>
    new Set(JSON.stringify(entities).match(/\/media\/(?:source|audio|image)\/[0-9a-f-]+/gu));
  const all = paths(eachProfile()[0]!.entities);
  for (const { scope, entities } of eachProfile()) {
    const seen = paths(entities);
    for (const path of all) {
      const [, , resource, id] = path.split("/");
      expect({ path, seen: canAccessMedia(scope, resource as "audio", id!) }).toEqual({
        path,
        seen: seen.has(path),
      });
    }
  }
});

it("updates search indexes and sort order when entity names change", () => {
  const { library, callers, artists } = made;
  const [owner] = callers;
  const scope = new LibraryScope(library, owner!);
  const rename = (name: string) =>
    expect(
      data(
        library.execute(owner!, {
          commandId: randomUUIDv7(),
          userId: owner!.userId,
          baseRevision: library.revision(),
          createdAt: new Date().toISOString(),
          command: {
            type: "artist.update",
            artistId: artists[0]!,
            patch: { name, sortName: null },
          },
        }),
      ),
    ).toMatchObject({ outcome: "applied" });
  expect(searchResults(scope, "Zanzibar", { offset: 0, limit: 10 }).total).toBe(0);
  for (const name of ["Zanzibar", "0 Zanzibar"]) {
    rename(name);
    const entities = projectedLibrary(library, scope.profile);
    for (const view of ["artists", "search"] as const) {
      expect(libraryPart(scope, view, { query: "zanzibar" }).part).toEqual(
        partOfLibrary(entities, view, { query: "zanzibar" }).part,
      );
    }
    expect(searchResults(scope, "zanzibar", { offset: 0, limit: 10 }).results[0]?.id).toBeDefined();
  }
  expect(libraryPart(scope, "artists").part.view).toBe("artists");
});

/** A library where one track is by an artist with every kind of name. */
async function editedLibrary() {
  const { db, library } = await openLibrary();
  const userId = randomUUIDv7();
  const owner: LibraryCaller = { userId, ownerName: "Owner", profileId: null, mediaOrigin: null };
  const execute = (command: object) =>
    expect(
      data(
        library.execute(owner, {
          commandId: randomUUIDv7(),
          userId,
          baseRevision: library.revision(),
          createdAt: new Date().toISOString(),
          command,
        }),
      ),
    ).toMatchObject({ outcome: "applied" });
  const [singer, other, soundtrack, single, bgm, offVocal, found, left] = Array.from(
    { length: 8 },
    () => randomUUIDv7(),
  ) as [string, string, string, string, string, string, string, string];
  execute({
    type: "artist.create",
    artistId: singer,
    name: "髙橋 Zoé",
    sortName: "たかはし ぞえ",
    aliases: ["Zed"],
  });
  execute({ type: "artist.create", artistId: other, name: "Artist" });
  execute({ type: "tag.create", tagId: bgm, name: "BGM" });
  execute({ type: "tag.create", tagId: offVocal, name: "off vocal" });
  const credits = [{ artistId: other, role: "primary" }];
  execute({
    type: "album.create",
    albumId: soundtrack,
    title: "Soundtrack",
    credits,
  });
  execute({ type: "album.update", albumId: soundtrack, patch: { tagIds: [bgm] } });
  execute({ type: "album.create", albumId: single, title: "Single", credits });
  for (const [id, albumId, title] of [
    [found, soundtrack, "Ｓｎｏｗ　Flakes"],
    [left, single, "ユキ"],
  ] as const) {
    createTrack(library, {
      userId,
      revision: library.revision(),
      track: { id, albumId, artistId: other, title },
    });
  }
  execute({
    type: "track.update",
    trackId: found,
    patch: {
      sortTitle: "First",
      tagIds: [offVocal],
      credits: [{ artistId: singer, role: "primary", creditedAs: "Zoé T." }],
    },
  });
  return {
    db,
    found,
    match: (query: string) => tracksMatching(new LibraryScope(library, owner), query, 10),
  };
}

it("edits a track by its title, its artists' names and its tags, and by nothing looser", async () => {
  const { db, found, match } = await editedLibrary();
  for (const query of [
    "snow flakes",
    "SNOW",
    "髙橋",
    "zoé t.",
    "zed",
    "snow tag:bgm",
    'tag:"off vocal"',
  ]) {
    expect({ query, ...match(query) }).toEqual({ query, total: 1, trackIds: [found] });
  }
  for (const query of [
    // Kana, accents, forms of a kanji, punctuation and readings, which search ignores.
    "ゆき",
    "zoe",
    "高橋",
    "snow-flakes",
    "たかはし",
    // Exclude sort titles, multi-field matches, album titles, and excluded tags.
    "first",
    "flakes 髙橋",
    "soundtrack",
    "snow -tag:bgm",
    " ",
  ]) {
    expect({ query, ...match(query) }).toEqual({ query, total: 0, trackIds: [] });
  }
  db.close();
});
