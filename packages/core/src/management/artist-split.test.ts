import { describe, expect, it } from "vite-plus/test";

import type { ArtistCredit } from "../library/credits.ts";
import { EntitySchema, type Entity } from "../library/entities.ts";
import { LIMITS, LIMIT_EXCEEDED } from "../limits.ts";
import { UserIdSchema } from "../primitives.ts";
import { previewArtistSplit } from "./change-previews.ts";
import { planLibraryCommand } from "./management-plan.ts";
import { ArtistSplitCommandSchema } from "./management.ts";
import { LibraryCommandPlanError } from "./plan/draft.ts";

const id = (suffix: string) => `0198f4ec-7bb9-7000-8000-${suffix.padStart(12, "0")}`;
const userId = UserIdSchema.parse(id("1"));
const at = "2026-07-31T00:00:00.000Z";
const record = { userId, revision: 1, createdAt: at, updatedAt: at };
const [joint, a, b, c, writer, other] = ["10", "11", "12", "13", "14", "15"].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
];

const artist = (artistId: string, name: string, aliases: string[] = []) =>
  EntitySchema.parse({
    entityType: "artist",
    id: artistId,
    name,
    aliases,
    description: "",
    ...record,
  });
const track = (suffix: string, credits: object[]) =>
  EntitySchema.parse({
    entityType: "track",
    id: id(suffix),
    title: `Track ${suffix}`,
    albumId: id("90"),
    sourceFileId: id("91"),
    trackNumber: 1,
    durationMs: 1_000,
    credits,
    ...record,
  });
const artists = (name: string, aliases?: string[]) => [
  artist(joint, name, aliases),
  artist(a, "A"),
  artist(b, "B"),
  artist(writer, "Writer"),
  artist(other, "Other"),
];

const parts = [
  { artistId: a },
  { artistId: b, role: "featured", leadingJoin: " feat." },
  { artistId: c, createName: "C", role: "featured", leadingJoin: " & " },
];

function split(entities: Entity[], fields: object = { parts }) {
  const command = ArtistSplitCommandSchema.parse({
    type: "artist.split",
    sourceArtistId: joint,
    ...fields,
  });
  const { writes } = planLibraryCommand(entities, command, userId, at);
  const put = (entityId: string) =>
    writes.flatMap((write) =>
      write.type === "put" && write.entity.id === entityId ? [write.entity] : [],
    )[0];
  const creditsOf = (suffix: string): ArtistCredit[] => {
    const entity = put(id(suffix));
    return entity?.entityType === "track" ? entity.credits : [];
  };
  const namesOf = (artistId: string) => {
    const entity = put(artistId);
    return entity?.entityType === "artist" ? entity.aliases : undefined;
  };
  return { creditsOf, namesOf, preview: previewArtistSplit(entities, command, writes) };
}

const short = (credits: ArtistCredit[]) =>
  credits.map(({ artistId, role, leadingJoin }) => [artistId, role, leadingJoin]);

describe("artist split", () => {
  it("replaces a credit in place between writers and later performers", () => {
    const { creditsOf, preview } = split([
      ...artists("A feat.B & C"),
      track("20", [
        { artistId: writer, role: "composer" },
        { artistId: joint, leadingJoin: " x " },
        { artistId: writer, role: "arranger" },
        { artistId: other, leadingJoin: " / " },
      ]),
    ]);
    expect(short(creditsOf("20"))).toEqual([
      [writer, "composer", null],
      [a, "primary", " x "],
      [b, "featured", " feat."],
      [c, "featured", " & "],
      [writer, "arranger", null],
      [other, "primary", " / "],
    ]);
    expect(preview.tracks).toMatchObject([
      {
        before: { artistLine: "A feat.B & C / Other" },
        after: { artistLine: "A feat.B & C / Other" },
      },
    ]);
    expect(preview.artists).toMatchObject([
      { name: "A", created: false },
      { name: "B", created: false },
      { name: "C", created: true, conflicts: [] },
    ]);
  });

  it("gives every artist the role of a writing credit and leaves out its singers", () => {
    const { creditsOf, preview } = split(
      [
        ...artists("A feat.B (CV. C)"),
        track("20", [
          { artistId: other },
          { artistId: joint, role: "lyricist", roleLabel: "Words" },
        ]),
      ],
      {
        parts: [
          { artistId: a },
          { artistId: b, role: "featured", leadingJoin: " feat." },
          { artistId: writer, role: "vocalist", roleLabel: "CV" },
        ],
      },
    );
    expect(creditsOf("20").slice(1)).toEqual([
      { artistId: a, role: "lyricist", roleLabel: "Words", creditedAs: null, leadingJoin: null },
      { artistId: b, role: "lyricist", roleLabel: "Words", creditedAs: null, leadingJoin: null },
    ]);
    expect(preview.artists.map(({ leftOutOf }) => leftOutOf)).toEqual([
      [],
      [],
      [{ role: "lyricist", albums: 0, tracks: 1 }],
    ]);
  });

  it("credits an affiliation once beside performing and writing credits", () => {
    const name = "A (B)";
    const { creditsOf, preview } = split(
      [
        ...artists(name),
        track("20", [
          { artistId: joint },
          { artistId: joint, role: "composer", roleLabel: "Music" },
          { artistId: joint, role: "arranger" },
        ]),
        track("21", [{ artistId: other }, { artistId: joint, role: "composer" }]),
      ],
      {
        parts: [
          { artistId: a, creditedAs: name },
          { artistId: b, role: "other", roleLabel: "Affiliation" },
        ],
      },
    );
    const member = {
      artistId: a,
      roleLabel: null,
      creditedAs: name,
      leadingJoin: null,
    };
    const group = {
      artistId: b,
      role: "other",
      roleLabel: "Affiliation",
      creditedAs: null,
      leadingJoin: null,
    };
    expect(creditsOf("20")).toEqual([
      { ...member, role: "primary" },
      group,
      { ...member, role: "composer", roleLabel: "Music" },
      { ...member, role: "arranger" },
    ]);
    expect(creditsOf("21").slice(1)).toEqual([{ ...member, role: "composer" }, group]);
    expect(preview.artists.flatMap(({ leftOutOf }) => leftOutOf)).toEqual([]);
  });

  it("keeps the whole name on a character, credits the voice actor and passes on the names", () => {
    const [name, variant] = ["A（CV.B）", "A (CV:B)"];
    const entities = [
      ...artists(name, [variant, "Unrelated"]),
      track("20", [{ artistId: joint }]),
      track("21", [{ artistId: joint, creditedAs: variant }]),
      track("22", [{ artistId: joint, creditedAs: "A" }]),
    ];
    const fields = {
      creditedAs: [null, variant],
      parts: [
        { artistId: a, creditedAs: name },
        { artistId: b, role: "vocalist", roleLabel: "CV" },
      ],
    };
    const { creditsOf, namesOf, preview } = split(entities, fields);
    expect(creditsOf("20")).toEqual([
      { artistId: a, role: "primary", roleLabel: null, creditedAs: name, leadingJoin: null },
      { artistId: b, role: "vocalist", roleLabel: "CV", creditedAs: null, leadingJoin: null },
    ]);
    expect(creditsOf("22")).toEqual([]);
    expect(namesOf(a)).toEqual([name, variant]);
    expect(namesOf(joint)).toEqual(["Unrelated"]);
    expect(preview.creditedAs).toEqual([
      { creditedAs: null, albums: 0, tracks: 1, split: true },
      { creditedAs: variant, albums: 0, tracks: 1, split: true },
      { creditedAs: "A", albums: 0, tracks: 1, split: false },
    ]);
    // Only the variant spelling changes on display.
    expect(
      preview.tracks.map(({ before, after }) => before.artistLine === after.artistLine),
    ).toEqual([true, false]);
  });

  it("drops an artist the split would credit twice and reports names already taken", () => {
    const { creditsOf, preview } = split(
      [...artists("A & c"), track("20", [{ artistId: a }, { artistId: joint }])],
      { parts: [{ artistId: a }, { artistId: c, createName: "ＯＴＨＥＲ", leadingJoin: " & " }] },
    );
    expect(short(creditsOf("20"))).toEqual([
      [a, "primary", null],
      [c, "primary", " & "],
    ]);
    expect(preview.artists[1]!.conflicts).toEqual([{ id: other, name: "Other" }]);
  });

  it("refuses a split that matches nothing, creates an existing artist or exceeds the limit", () => {
    const entities = [...artists("A & B"), track("20", [{ artistId: joint }])];
    const refusal = (code: string) => new LibraryCommandPlanError(code);
    expect(() => split(entities, { parts, creditedAs: [null, "Typo"] })).toThrow(
      refusal("credit_not_found"),
    );
    expect(() =>
      split(entities, { parts: [{ artistId: a }, { artistId: b, createName: "B" }] }),
    ).toThrow(refusal("already_exists"));
    const full = Array.from({ length: LIMITS.credits - 1 }, (_, index) => ({
      artistId: writer,
      role: "other",
      roleLabel: String(index),
    }));
    expect(() => split([...artists("A & B"), track("20", [{ artistId: joint }, ...full])])).toThrow(
      refusal(LIMIT_EXCEEDED),
    );
  });

  it("requires distinct artists and lets the first part keep its role and join", () => {
    const accepts = (list: object[]) =>
      ArtistSplitCommandSchema.safeParse({
        type: "artist.split",
        sourceArtistId: joint,
        parts: list,
      }).success;
    expect(accepts(parts)).toBe(true);
    expect(accepts([{ artistId: a }])).toBe(false);
    expect(accepts([{ artistId: a }, { artistId: a }])).toBe(false);
    expect(accepts([{ artistId: joint }, { artistId: a }])).toBe(false);
    expect(accepts([{ artistId: a, role: "featured" }, { artistId: b }])).toBe(false);
    expect(accepts([{ artistId: a, leadingJoin: " & " }, { artistId: b }])).toBe(false);
  });
});
