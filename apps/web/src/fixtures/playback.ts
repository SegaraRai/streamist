import type { LibraryPolicy } from "@streamist/core/guidance";
import type { ContextResolver } from "@streamist/core/playback";
import type { PlaybackConnectHandlers, PlaybackLink } from "@streamist/player/connect";

import { fixtureEntitiesFor } from "./entities.ts";
import { FixturePlaybackLink } from "./fixture-playback.ts";
import { isFixtureProfileId } from "./profiles.ts";
import { defaultPreviewScenarioId, previewScenarios, type PreviewScenario } from "./scenarios.ts";

const SCENARIO_KEY = "streamist:preview-scenario";
const SCENARIO_PARAM = "preview";
const POLICY_PATH = "/api/manage/library/policy";

export const fixturesEnabled = true as const;

export function previewScenarioHref(scenario: PreviewScenario): string {
  const url = new URL(scenario.href, "http://fixture.invalid");
  url.searchParams.set(SCENARIO_PARAM, scenario.id);
  return `${url.pathname}${url.search}${url.hash}`;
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

/** Creates an in-page playback hub link for the active preview scenario. */
export function createFixturePlaybackLink(
  handlers: PlaybackConnectHandlers,
  resolve: ContextResolver,
): PlaybackLink {
  const scenario = currentPreviewScenario();
  const profile = /(?:^|; )streamist_fixture_profile=([^;]*)/.exec(document.cookie)?.[1] ?? null;
  const trackIds = fixtureEntitiesFor(isFixtureProfileId(profile) ? profile : "standard").flatMap(
    (entity) => (entity.entityType === "track" ? [entity.id] : []),
  );
  return new FixturePlaybackLink(handlers, {
    resolve,
    online: scenario.online,
    devices: scenario.devices,
    playback: scenario.playback?.(trackIds) ?? null,
    elsewhere: scenario.savesPolicyElsewhere ? savePolicyElsewhere : null,
  });
}

/** Saves the library policy as another device would. */
async function savePolicyElsewhere(): Promise<void> {
  const answer = (await (await fetch(POLICY_PATH)).json()) as { data: LibraryPolicy };
  await fetch(POLICY_PATH, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text: `Saved on another device at ${new Date().toLocaleTimeString()}`,
      baseVersion: answer.data.version,
    }),
  });
}
