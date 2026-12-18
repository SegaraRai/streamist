import type { ContextResolver, TrackId } from "@streamist/core";

import type { PlaybackConnectHandlers, PlaybackLink } from "#lib/playback/playback-connect.ts";

import type { FixtureAccount } from "./account.ts";
import type { FixtureAuthorizationRequest, PreviewScenario } from "./scenarios.ts";

const unavailable = (): never => {
  throw new Error("Preview scenarios are not included in this product build");
};

export const previewAvailable = false;
export const previewScenarios: readonly PreviewScenario[] = [];
export const currentPreviewScenario = (): PreviewScenario => unavailable();
export const previewScenarioHref = (_scenario: PreviewScenario): string => unavailable();
export const fixturePlaybackLink = (
  _handlers: PlaybackConnectHandlers,
  _trackIds: readonly TrackId[],
  _resolve: ContextResolver,
): PlaybackLink => unavailable();
export const fixtureAccountLists = (): FixtureAccount => unavailable();
export const fixtureAuthorizationRequest = (_token: string): FixtureAuthorizationRequest | null =>
  null;
