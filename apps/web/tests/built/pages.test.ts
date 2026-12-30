import { createRequire } from "node:module";

import type { Server as KitServer } from "@sveltejs/kit";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";

import { libraryContents } from "#lib/library/library-contents.ts";

import { fixtureEntitiesFor } from "../../src/fixtures/entities.ts";
import type { FixtureProfileId } from "../../src/fixtures/profiles.ts";
import { fixtureApp } from "../../src/fixtures/server/app.ts";

/*
 * Renders each page using the built SvelteKit server and verifies the initial SSR HTML before any
 * client script runs. The fixture server handles API requests.
 */

const ORIGIN = "https://music.example.com";

let server: KitServer;
/** Authorization decision payloads received by the API. */
const decisions: unknown[] = [];

beforeAll(async () => {
  // Provides Cloudflare Worker bindings expected by the adapter outside a Workers runtime.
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
  // Load directly via Node so Vitest does not re-transform the built server output.
  const load = createRequire(new URL("../../.svelte-kit/output/server/", import.meta.url));
  const { Server } = load("./index.js") as { Server: new (manifest: unknown) => KitServer };
  const { manifest } = load("./manifest.js") as { manifest: unknown };
  server = new Server(manifest);
  await server.init({ env: {} });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

/** Renders `path` via SSR and returns its raw HTML and stripped visible text. */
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
  // The albums for today are picked by the day on the device, which loads them itself.
  ["/", album.title],
  ["/albums", album.title],
  [`/albums/${album.id}`, album.title],
  [`/albums/${album.id}/files`, album.title],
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
])(
  "renders %s from a large library and active playback without JavaScript",
  async (path, shown) => {
    const { text } = await textOf(path);
    expect(text).toContain(shown);
    expect(text).not.toMatch(LOADING);
    // Active playback state: current track and active device name.
    expect(text).toContain(large.tracks[2]!.title);
    expect(text).toContain("Living room");
  },
);

it("renders library tags on the Settings page", async () => {
  const tag = libraryContents(fixtureEntitiesFor("standard")).tags[0]!;
  expect((await textOf("/settings", { profile: "standard" })).text).toContain(tag.name);
});

it("renders playback history entries", async () => {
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

it("renders trash entries and backup status", async () => {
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

// OAuth connection pages render in the account's locale (Japanese in this fixture).
it("renders OAuth consent details or an error when the request is invalid", async () => {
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

it("prefills the device name reported by the requesting app", async () => {
  const { html } = await textOf("/oauth/consent?request=fixture-windows");
  expect(html).toMatch(/<input[^>]*value="DESKTOP-5F2K9QX"/u);
});

it("renders a valid CLI authorization code or an empty/declined state", async () => {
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

it("renders OAuth completion and error states without reflecting arbitrary query text", async () => {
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

/** Submits a consent page form as a non-JavaScript browser POST. */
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

it("approves or denies an app without JavaScript", async () => {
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

  // Submitting with no scopes checked sends no scope fields and must not fall back to suggested scopes.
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

it("preserves submitted form values when a no-JS consent submission fails", async () => {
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

it("ensures Enter submits approval by keeping a single submit button in the connect form", async () => {
  const { html } = await textOf("/oauth/consent?request=fixture-metadata");
  const form = /<form[^>]*id="connect-app"[\s\S]*?<\/form>/u.exec(html)![0];
  const submits = form.match(/<button[^>]*type="submit"[^>]*>/gu)!;
  expect(submits.filter((button) => !button.includes('form="refuse-app"'))).toHaveLength(1);
});

it("renders a search form that works without JavaScript", async () => {
  const { html } = await textOf("/search");
  expect(html).toMatch(/<form[^>]*action="\/search"/u);
  expect(html).toMatch(/<input[^>]*name="q"/u);
});

it("renders device settings from the request cookie", async () => {
  const settings = encodeURIComponent(JSON.stringify({ theme: "dark", deviceName: "Desk" }));
  const { html } = await textOf("/settings", { cookies: `streamist_device_settings=${settings}` });
  expect(html).toMatch(/<option value="dark" selected/u);
  expect(html).toContain('value="Desk"');
});

it.each([
  ["/albums?sort=title", `${ORIGIN}/albums?sort=title`],
  ["/.//evil.example/", `${ORIGIN}//evil.example/`],
  ["https://evil.example/", `${ORIGIN}/`],
])("sends a signed-in user from the login page with returnTo=%s to %s", async (returnTo, to) => {
  const response = await server.respond(
    new Request(`${ORIGIN}/login?returnTo=${encodeURIComponent(returnTo)}`, {
      headers: {
        cookie: "streamist_fixture_profile=standard; streamist_preview_scenario=remote",
      },
    }),
    { getClientAddress: () => "127.0.0.1" },
  );
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(to);
});
