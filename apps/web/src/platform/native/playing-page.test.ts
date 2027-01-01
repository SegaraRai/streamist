import { beforeEach, expect, it, vi } from "vite-plus/test";

import { ClientContext } from "#lib/client-context.svelte.ts";

import { followPlayingPage } from "./playing-page.ts";
import { scopeFromPath } from "./scope.ts";

const LIBRARY = `/a/${"a".repeat(64)}/p/owner`;
const OTHER = `/a/${"b".repeat(64)}/p/owner`;

const host = vi.hoisted(() => ({
  asked: null as string | null,
  tap: () => {},
  closes: true,
}));
const goto = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async () => {
    const { asked } = host;
    host.asked = null;
    return asked;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_event: string, handler: () => void) => {
    host.tap = handler;
  },
}));
vi.mock("$app/navigation", () => ({ goto }));
vi.mock("#lib/ui/popover.ts", () => ({ closeMenusAndDialogs: () => host.closes }));

const assign = vi.fn();
const client = new ClientContext(scopeFromPath(LIBRARY)!);

async function tap(path: string | null) {
  host.asked = path;
  host.tap();
  await new Promise((resolve) => setTimeout(resolve));
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("location", { pathname: `${LIBRARY}/albums/1`, assign });
  host.asked = null;
  host.closes = true;
  await followPlayingPage(client);
});

it("navigates within the library and loads the page of another account", async () => {
  await tap(`${LIBRARY}/albums/2`);
  expect(goto).toHaveBeenCalledExactlyOnceWith(`${LIBRARY}/albums/2`);
  expect(assign).not.toHaveBeenCalled();

  await tap(`${OTHER}/albums/2`);
  expect(assign).toHaveBeenCalledExactlyOnceWith(`${OTHER}/albums/2`);
  expect(goto).toHaveBeenCalledOnce();
});

it("follows a tap from before the page listened", async () => {
  host.asked = `${LIBRARY}/albums/2`;
  await followPlayingPage(client);
  expect(goto).toHaveBeenCalledExactlyOnceWith(`${LIBRARY}/albums/2`);
});

it("stays on the album itself, without a path, and while a dialog asks about changes", async () => {
  await tap(`${LIBRARY}/albums/1`);
  await tap(null);
  host.closes = false;
  await tap(`${LIBRARY}/albums/2`);
  expect(goto).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
});
