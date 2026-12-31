import { expect, it } from "vite-plus/test";

import { renameEditedLanguage, renameEntityLanguage } from "./rename-languages.ts";

it("renames the language of saved entities", () => {
  const entities = [
    { entityType: "artist", language: "ja" },
    { entityType: "album", language: null },
    { entityType: "track", titleLanguage: "en" },
    { entityType: "tag", name: "Live" },
  ];
  entities.forEach(renameEntityLanguage);
  expect(entities).toEqual([
    { entityType: "artist", nameLanguage: "ja" },
    { entityType: "album", titleLanguage: null },
    { entityType: "track", titleLanguage: "en" },
    { entityType: "tag", name: "Live" },
  ]);
});

it("renames the language in edits that were not sent", () => {
  const commands = [
    { type: "track.update", patch: { title: "Intro", language: "ja" } },
    { type: "artist.update", patch: { language: null } },
    { type: "playlist.update", patch: { title: "Mix" } },
    { type: "track.delete", trackId: "track" },
  ];
  commands.forEach(renameEditedLanguage);
  expect(commands).toEqual([
    { type: "track.update", patch: { title: "Intro", titleLanguage: "ja" } },
    { type: "artist.update", patch: { nameLanguage: null } },
    { type: "playlist.update", patch: { title: "Mix" } },
    { type: "track.delete", trackId: "track" },
  ]);
});
