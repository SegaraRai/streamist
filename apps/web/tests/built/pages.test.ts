import { createRequire } from "node:module";

import type { Server as KitServer } from "@sveltejs/kit";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";

import { libraryContents } from "#lib/library/library-contents.ts";

import { fixtureEntitiesFor } from "../../src/fixtures/entities.ts";
import type { FixtureProfileId } from "../../src/fixtures/profiles.ts";
import { fixtureApp } from "../../src/fixtures/server/app.ts";

/*
 * Renders every page with the built server and reads its HTML as it arrives, before any script
 * runs: each must already show its content. The fixture server answers for the API.
 */

const ORIGIN = "https://music.example.com";

let server: KitServer;
/** The answers to authorization requests that reached the API. */
const decisions: unknown[] = [];

beforeAll(async () => {
  // Where the adapter finds the Worker's bindings when the server does not run in a Worker.
  vi.stubGlobal("__sveltekit_cloudflare_platform", {
    env: {
      API: {
        fetch: async (request: Request) => {
          if (request.url.endsWith("/decision")) {
            decisions.push(await request.clone().json());
          }
          return fixtureApp.fetch(request);
        },
      },
    },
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
  {
    profile = "large",
    scenario = "remote",
    cookies = "",
  }: { profile?: FixtureProfileId; scenario?: string; cookies?: string } = {},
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

it("shows what was played", async () => {
  const { text } = await textOf("/history", { profile: "standard" });
  expect(text).not.toMatch(LOADING);
  const { data } = (await (
    await fixtureApp.request("/api/plays", {
      headers: { cookie: "streamist_fixture_profile=standard" },
    })
  ).json()) as { data: { plays: { trackTitle: string }[] } };
  expect(data.plays.length).toBeGreaterThan(0);
  expect(text).toContain(data.plays[0]!.trackTitle);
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

// The pages that connect an app are in the language of the account, which is Japanese here.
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

it("suggests the name of the device that the app runs on", async () => {
  const { html } = await textOf("/oauth/consent?request=fixture-windows");
  expect(html).toMatch(/<input[^>]*value="DESKTOP-5F2K9QX"/u);
});

it("shows the code to copy into a terminal, or that there is none", async () => {
  const code = "q7Zr0nWm3xVtB5yLk2JdPfGs8HcTa1UeRi6OvNbXwE4";
  expect((await textOf(`/oauth/code?code=${code}&state=x`)).text).toContain(code);
  const refused = await textOf("/oauth/code?error=access_denied&state=x");
  expect(refused.text).toContain("アプリを接続しませんでした");
  for (const query of ["", "?error=invalid_scope&state=x", "?code=call+this+number"]) {
    const { text } = await textOf(`/oauth/code${query}`);
    expect(text).toContain("コピーするコードがありません");
    expect(text).not.toContain("call this number");
  }
});

it("says how a sign-in ended and why an app is refused, in no words of the link", async () => {
  expect((await textOf("/oauth/done?result=connected")).text).toContain("アプリと連携しました");
  expect((await textOf("/oauth/done?result=declined")).text).toContain(
    "アプリを接続しませんでした",
  );
  for (const query of ["", "?result=Call+this+number"]) {
    const { text } = await textOf(`/oauth/done${query}`);
    expect(text).toContain("アプリと連携できませんでした");
    expect(text).not.toContain("Call this number");
  }
  const refused = await textOf(
    "/oauth/error?problem=metadata_auth_method&client=agent.example&redirect=Call+this+number",
  );
  expect(refused.text).toContain("metadata_auth_method");
  expect(refused.text).toContain("agent.example");
  expect(refused.text).not.toContain("Call this number");
});

/** Submits a form of the consent page as a browser without scripts does. */
async function answerConsent(formId: string, fields: (names: string[]) => [string, string][]) {
  const path = "/oauth/consent?request=fixture-metadata";
  const { html } = await textOf(path);
  const form = new RegExp(`<form[^>]*id="${formId}"[^>]*>[\\s\\S]*?</form>`, "u").exec(html)![0];
  const action = /action="([^"]*)"/u.exec(form)![1]!.replaceAll("&amp;", "&");
  const names = [...form.matchAll(/<input[^>]*name="([^"]*)"/gu)].map((match) => match[1]!);
  const response = await server.respond(
    new Request(new URL(action, `${ORIGIN}${path}`), {
      method: "POST",
      headers: {
        accept: "text/html",
        origin: ORIGIN,
        "content-type": "application/x-www-form-urlencoded",
        cookie: "streamist_fixture_profile=large; streamist_preview_scenario=remote",
      },
      body: new URLSearchParams(fields(names)).toString(),
    }),
    { getClientAddress: () => "127.0.0.1" },
  );
  return { status: response.status, html: await response.text() };
}

it("connects or refuses an app without scripts", async () => {
  const named = (names: string[], field: string) => names.find((name) => name.includes(field))!;
  decisions.length = 0;
  const connected = await answerConsent("connect-app", (names) => [
    [named(names, "request"), "fixture-metadata"],
    [named(names, "scopes"), "playback"],
    [named(names, "scopes"), "uploads"],
    [named(names, "name"), " Work PC "],
  ]);
  expect(connected.status).toBe(200);
  expect(connected.html).toContain("アプリに戻る");
  expect(connected.html).toMatch(/<noscript><meta http-equiv="refresh"/u);

  // No checked permission sends no field, and must not become the suggested ones.
  await answerConsent("connect-app", (names) => [
    [named(names, "request"), "fixture-metadata"],
    [named(names, "name"), ""],
  ]);
  const refused = await answerConsent("refuse-app", (names) => [
    [named(names, "request"), "fixture-metadata"],
  ]);
  expect(refused.html).toContain("アプリに戻る");
  expect(decisions).toEqual([
    { accept: true, scopes: ["playback", "uploads"], name: "Work PC" },
    { accept: true, scopes: [], name: null },
    { accept: false, scopes: [], name: null },
  ]);
});

it("keeps what was chosen when an answer without scripts is refused", async () => {
  const refused = await answerConsent("connect-app", (names) => [
    [names.find((name) => name.includes("request"))!, "fixture-unavailable"],
    [names.find((name) => name.includes("scopes"))!, "uploads"],
    [names.find((name) => name.includes("name"))!, "Work PC"],
  ]);
  expect(refused.html).toContain('role="alert"');
  expect(refused.html).toMatch(/<input[^>]*value="uploads"[^>]*checked/u);
  expect(refused.html).not.toMatch(/<input[^>]*value="playback"[^>]*checked/u);
  expect(refused.html).toContain('value="Work PC"');
});

it("lets Enter connect an app: its form holds no other submit button", async () => {
  const { html } = await textOf("/oauth/consent?request=fixture-metadata");
  const form = /<form[^>]*id="connect-app"[\s\S]*?<\/form>/u.exec(html)![0];
  const submits = form.match(/<button[^>]*type="submit"[^>]*>/gu)!;
  expect(submits.filter((button) => !button.includes('form="refuse-app"'))).toHaveLength(1);
});

it("searches with a form that works without scripts", async () => {
  const { html } = await textOf("/search");
  expect(html).toMatch(/<form[^>]*action="\/search"/u);
  expect(html).toMatch(/<input[^>]*name="q"/u);
});

it("renders the settings of the device that asks", async () => {
  const settings = encodeURIComponent(JSON.stringify({ theme: "dark", deviceName: "Desk" }));
  const { html } = await textOf("/settings", { cookies: `streamist_device_settings=${settings}` });
  expect(html).toMatch(/<option value="dark" selected/u);
  expect(html).toContain('value="Desk"');
});
