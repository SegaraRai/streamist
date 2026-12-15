import type { TrackId } from "@streamist/core";

import type { PlaybackConnectHandlers, PlaybackLink } from "#lib/playback/playback-connect.ts";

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
): PlaybackLink {
  const scenario = currentPreviewScenario();
  return new FixturePlaybackLink(handlers, {
    online: scenario.online,
    devices: scenario.devices,
    playback: scenario.playback?.(trackIds) ?? null,
  });
}

const allScopes = ["account:read", "library:read", "library:write", "playback", "uploads"];

/** An authorization request as `GET /oauth/request/:token` answers, for `fixture-*` tokens. */
export function fixtureAuthorizationRequest(token: string): FixtureAuthorizationRequest | null {
  switch (token) {
    case "fixture-mcp":
      return {
        client: {
          id: "streamist-mcp-http",
          name: "Streamist MCP",
          platform: "MCP",
        },
        scope: [...allScopes, "offline_access"].join(" "),
        required: ["library:read"],
        optional: allScopes.filter((scope) => scope !== "library:read"),
        suggested: ["account:read", "playback"],
      };
    case "fixture-cli":
      return {
        client: {
          id: "streamist-cli",
          name: "Streamist CLI",
          platform: "CLI",
        },
        scope: [...allScopes, "offline_access"].join(" "),
        required: ["account:read", "library:read"],
        optional: allScopes.filter((scope) => scope !== "account:read" && scope !== "library:read"),
        suggested: allScopes.filter(
          (scope) => scope !== "account:read" && scope !== "library:read",
        ),
      };
    case "fixture-windows":
      return {
        client: {
          id: "streamist-windows",
          name: "Streamist for Windows",
          platform: "Windows",
        },
        scope: ["account:read", "account:write", ...allScopes.slice(1), "offline_access"].join(" "),
        required: ["account:read", "account:write", ...allScopes.slice(1)],
        optional: [],
        suggested: [],
      };
    default:
      return null;
  }
}
