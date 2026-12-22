import { createRequire } from "node:module";

import type { Server as KitServer } from "@sveltejs/kit";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";

import { fixtureEntitiesFor } from "../../src/fixtures/entities";
import type { FixtureProfileId } from "../../src/fixtures/profiles";
import { fixtureApp } from "../../src/fixtures/server/app";
import { libraryContents } from "../../src/lib/library/library-contents";

/*
 * Renders every page with the built server and reads its HTML as it arrives, before any script
 * runs: each must already show its content. The fixture server answers for the API.
 */

const ORIGIN = "https://music.example.com";

let server: KitServer;

beforeAll(async () => {
  // Where the adapter finds the Worker's bindings when the server does not run in a Worker.
  vi.stubGlobal("__sveltekit_cloudflare_platform", {
    env: { API: { fetch: (request: Request) => fixtureApp.fetch(request) } },
  });
  // Loaded by Node itself: the test runner would compile the built files again.
  const load = createRequire(new URL("../../.svelte-kit/output/server/", import.meta.url));
  const { Server } = load("./index.js") as { Server: new (manifest: unknown) => KitServer };
  const { manifest } = load("./manifest.js") as { manifest: unknown };
  server = new Server(manifest);
  await server.init({ env: {} });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

/** The text of a page as the server sends it. */
async function textOf(
  path: string,
  { profile = "large" as FixtureProfileId, scenario = "remote", cookies = "" } = {},
) {
  const response = await server.respond(
    new Request(`${ORIGIN}${path}`, {
      headers: {
        cookie: `streamist_fixture_profile=${profile}; streamist_preview_scenario=${scenario}; ${cookies}`,
      },
    }),
    { getClientAddress: () => "127.0.0.1" },
  );
  expect(response.status, path).toBe(200);
  const html = await response.text();
  return {
    html,
    text: html
      .replaceAll(/<(script|style)[\s\S]*?<\/\1>/gu, "")
      .replaceAll(/<!--[\s\S]*?-->/gu, "")
      .replaceAll(/<[^>]*>/gu, " ")
      .replaceAll("&amp;", "&")
      .replaceAll(/\s+/gu, " "),
  };
}

const LOADING = /Loading|Getting everything ready|読み込み中|読み込んでいます/u;

const large = libraryContents(fixtureEntitiesFor("large"));
const first = (kind: "album" | "artist" | "playlist") =>
  large.collections.find((collection) => collection.kind === kind)!;
const [album, artist, playlist] = [first("album"), first("artist"), first("playlist")];
const track = large.tracks[0]!;

it.each([
  ["/", track.title],
  ["/albums", album.title],
  [`/albums/${album.id}`, album.title],
  [`/albums/${album.id}/images`, album.title],
  ["/artists", artist.title],
  [`/artists/${artist.id}`, artist.title],
  [`/artists/${artist.id}/images`, artist.title],
  ["/playlists", playlist.title],
  [`/playlists/${playlist.id}`, playlist.title],
  [`/playlists/${playlist.id}/images`, playlist.title],
  ["/tracks", track.title],
  [`/search?q=${encodeURIComponent(album.title)}`, album.title],
  ["/now-playing", large.tracks[2]!.title],
  ["/settings", "Windows Hello"],
  ["/settings/licenses", "MIT License"],
  ["/profiles", "Owner"],
  ["/upload", ".flac"],
])("shows %s of a large library, and what plays, without scripts", async (path, shown) => {
  const { text } = await textOf(path);
  expect(text).toContain(shown);
  expect(text).not.toMatch(LOADING);
  // The player: the track, and the device it plays on.
  expect(text).toContain(large.tracks[2]!.title);
  expect(text).toContain("Living room");
});

it("shows the tags of a library in Settings", async () => {
  const tag = libraryContents(fixtureEntitiesFor("standard")).tags[0]!;
  expect((await textOf("/settings", { profile: "standard" })).text).toContain(tag.name);
});

it("shows what is in the trash, and the state of the backups", async () => {
  const trash = await textOf("/trash", { profile: "standard", scenario: "trash-typical" });
  expect(trash.text).not.toMatch(LOADING);
  const { data } = (await (
    await fixtureApp.request("/api/manage/library/trash", {
      headers: {
        cookie: "streamist_fixture_profile=standard; streamist_preview_scenario=trash-typical",
      },
    })
  ).json()) as { data: { entries: { name: string }[] } };
  expect(data.entries.length).toBeGreaterThan(0);
  expect(trash.text).toContain(data.entries[0]!.name);

  const instance = await textOf("/instance", { scenario: "instance-typical" });
  expect(instance.text).not.toMatch(LOADING);
  expect(instance.html).toContain('id="backups"');
});

it("asks for consent with what the app wants, or says why it cannot", async () => {
  const asked = await textOf("/oauth/consent?request=fixture-metadata");
  expect(asked.text).toContain("Example Agent");
  expect(asked.text).toContain("agent.example");
  expect(asked.html).toMatch(/<input[^>]*value="playback"[^>]*checked/u);
  for (const query of ["", "?request=unknown", "?request=fixture-answered"]) {
    const { text } = await textOf(`/oauth/consent${query}`);
    expect(text).not.toMatch(LOADING);
    expect(text).not.toContain("Example Agent");
  }
});

it("renders the settings of the device that asks", async () => {
  const settings = encodeURIComponent(JSON.stringify({ theme: "dark", deviceName: "Desk" }));
  const { html } = await textOf("/settings", { cookies: `streamist_device_settings=${settings}` });
  expect(html).toMatch(/<option value="dark" selected/u);
  expect(html).toContain('value="Desk"');
});
