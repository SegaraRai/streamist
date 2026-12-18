import { TOKEN_SCOPES, type ContextResolver, type TrackId } from "@streamist/core";

import type { PlaybackConnectHandlers, PlaybackLink } from "#lib/playback/playback-connect.ts";

import { fixtureAccount, type FixtureAccount } from "./account.ts";
import { FixturePlaybackLink } from "./fixture-playback.ts";
import {
  defaultPreviewScenarioId,
  previewScenarios,
  type FixtureAuthorizationRequest,
  type PreviewScenario,
} from "./scenarios.ts";

/*
 * Preview scenarios: states of the app that need an API or other devices, reproduced in fixture
 * builds. Any page takes `?preview=<id>`, which holds for the tab until another is chosen; the
 * fixture account menu lists them.
 */

export { previewScenarios };

/** The account's lists in Settings for the current scenario. */
export function fixtureAccountLists(): FixtureAccount {
  return fixtureAccount(currentPreviewScenario().account ?? "typical");
}

const SCENARIO_KEY = "streamist:preview-scenario";
const SCENARIO_PARAM = "preview";

export const previewAvailable = true;

/** Where a scenario shows, with the parameter that chooses it. */
export function previewScenarioHref(scenario: PreviewScenario): string {
  const url = new URL(scenario.href, "http://fixture.invalid");
  url.searchParams.set(SCENARIO_PARAM, scenario.id);
  return `${url.pathname}${url.search}`;
}

export function currentPreviewScenario(): PreviewScenario {
  const chosen = new URL(location.href).searchParams.get(SCENARIO_PARAM);
  if (chosen && previewScenarios.some((scenario) => scenario.id === chosen)) {
    sessionStorage.setItem(SCENARIO_KEY, chosen);
  }
  const id = sessionStorage.getItem(SCENARIO_KEY) ?? defaultPreviewScenarioId;
  return (
    previewScenarios.find((scenario) => scenario.id === id) ??
    previewScenarios.find((scenario) => scenario.id === defaultPreviewScenarioId)!
  );
}

/** The playback hub of the current scenario, run in the page. */
export function fixturePlaybackLink(
  handlers: PlaybackConnectHandlers,
  trackIds: readonly TrackId[],
  resolve: ContextResolver,
): PlaybackLink {
  const scenario = currentPreviewScenario();
  return new FixturePlaybackLink(handlers, {
    resolve,
    online: scenario.online,
    devices: scenario.devices,
    playback: scenario.playback?.(trackIds) ?? null,
  });
}

/**
 * An authorization request as `GET /oauth/request/:token` answers, for `fixture-*` tokens. The
 * scopes come in the order the server lists them.
 */
export function fixtureAuthorizationRequest(token: string): FixtureAuthorizationRequest | null {
  const optional = TOKEN_SCOPES.filter((scope) => scope !== "library:read");
  switch (token) {
    case "fixture-mcp":
      return {
        client: {
          id: "streamist-mcp-http",
          name: "Streamist MCP",
          platform: "MCP",
          host: null,
        },
        redirect: {
          host: "127.0.0.1:49152",
          local: false,
        },
        scope: [...TOKEN_SCOPES, "offline_access"].join(" "),
        required: ["library:read"],
        optional,
        suggested: ["playback"],
      };
    case "fixture-cli":
      return {
        client: {
          id: "streamist-cli",
          name: "Streamist CLI",
          platform: "CLI",
          host: null,
        },
        redirect: {
          host: "127.0.0.1:49152",
          local: false,
        },
        scope: [...TOKEN_SCOPES, "offline_access"].join(" "),
        required: ["library:read"],
        optional,
        suggested: ["library:write", "playback", "uploads"],
      };
    case "fixture-metadata":
      return {
        client: {
          id: "https://agent.example/oauth/client.json",
          name: "Example Agent",
          platform: "MCP",
          host: "agent.example",
        },
        redirect: {
          host: "127.0.0.1:33418",
          local: true,
        },
        scope: [...TOKEN_SCOPES, "offline_access"].join(" "),
        required: ["library:read"],
        optional,
        suggested: ["playback"],
      };
    case "fixture-windows":
      return {
        client: {
          id: "streamist-windows",
          name: "Streamist for Windows",
          platform: "Windows",
          host: null,
        },
        redirect: {
          host: "127.0.0.1:49152",
          local: false,
        },
        scope: [...TOKEN_SCOPES, "offline_access"].join(" "),
        required: [...TOKEN_SCOPES],
        optional: [],
        suggested: [],
      };
    default:
      return null;
  }
}
