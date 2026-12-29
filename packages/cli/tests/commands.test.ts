import type { MediaDownloadItem, PublicLibraryEntity } from "@streamist/core/library";
import { expect, it } from "vite-plus/test";

import { createProgram } from "../src/bin/program.ts";
import { safeName, targetPath } from "../src/library/download.ts";
import { buildPatch, collectSet, intUpTo } from "../src/shared/options.ts";
import { displayWidth } from "../src/shared/output.ts";

it("parses --set as text or typed JSON", () => {
  let patch = collectSet("title=1999");
  patch = collectSet("trackNumber:=3", patch);
  patch = collectSet("comment:=null", patch);
  expect(patch).toEqual({ title: "1999", trackNumber: 3, comment: null });
  expect(() => collectSet("broken")).toThrow();
  expect(() => collectSet("n:={")).toThrow();
  expect(buildPatch({ patch: { title: "A", genre: "B" }, set: { title: "C" } })).toEqual({
    title: "C",
    genre: "B",
  });
  expect(() => buildPatch({})).toThrow();
});

it("accepts only integers within the allowed range", () => {
  const parse = intUpTo(16);
  expect([parse("1"), parse("16")]).toEqual([1, 16]);
  for (const value of ["0", "17", "2.5", "many", ""]) {
    expect(() => parse(value), value).toThrow("Expected an integer from 1 to 16.");
  }
});

it("makes file names safe on every platform", () => {
  expect(safeName('AC/DC: "Live"?')).toBe("AC_DC_ _Live__");
  expect(safeName("con.flac")).toBe("_con.flac");
  expect(safeName("trailing. ")).toBe("trailing");
});

it("places files under artist and album folders", () => {
  const entities = new Map<string, PublicLibraryEntity>([
    ["artist", { entityType: "artist", id: "artist", name: "Artist" } as PublicLibraryEntity],
    [
      "album",
      {
        entityType: "album",
        id: "album",
        title: "Album",
        credits: [{ artistId: "artist", role: "primary" }],
      } as PublicLibraryEntity,
    ],
  ]);
  const item: MediaDownloadItem = {
    path: "/media/audio/x",
    entityType: "track",
    entityId: "t",
    albumId: "album",
    discNumber: 2,
    trackNumber: 3,
  };
  expect(
    targetPath(item, { filename: "Song.m4a" }, entities, { flat: false, quality: "encoded" }),
  ).toMatch(/^Artist[\\/]Album[\\/]2-03 Song\.m4a$/u);
  expect(
    targetPath(item, { filename: "a.flac" }, entities, { flat: true, quality: "original" }),
  ).toBe("a.flac");
});

it("counts wide characters as two columns", () => {
  expect(displayWidth("abc")).toBe(3);
  expect(displayWidth("日本")).toBe(4);
});

it("registers all CLI commands without conflicts", () => {
  const program = createProgram();
  const playback = program.commands.find((cmd) => cmd.name() === "playback");
  const subcommands = playback?.commands.map((cmd) => cmd.name()) ?? [];
  expect(subcommands).toContain("queue");
  expect(subcommands).toContain("enqueue");
  const backups = program.commands.find((cmd) => cmd.name() === "backups");
  expect(backups?.commands.map((cmd) => cmd.name())).toEqual(["status", "run"]);
  const attachment = program.commands.find((cmd) => cmd.name() === "attachment");
  expect(attachment?.commands.map((cmd) => cmd.name())).toEqual([
    "list",
    "add",
    "rename",
    "move",
    "delete",
  ]);
});
