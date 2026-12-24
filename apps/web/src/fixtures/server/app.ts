import { Hono } from "hono";

import { isFixtureProfileId, type FixtureProfileId } from "../profiles.ts";
import {
  defaultPreviewScenarioId,
  previewScenarios,
  type PreviewFault,
  type PreviewScenario,
} from "../scenarios.ts";
import { accountRoutes } from "./routes/account.ts";
import { authRoutes } from "./routes/auth.ts";
import { instanceRoutes } from "./routes/instance.ts";
import { libraryRoutes } from "./routes/library.ts";
import { mediaApiRoutes, mediaRoutes } from "./routes/media.ts";
import { oauthRoutes } from "./routes/oauth.ts";
import { playRoutes } from "./routes/plays.ts";
import { trashRoutes } from "./routes/trash.ts";
import {
  fail,
  getFixtureAccountState,
  getFixtureProfileState,
  ok,
  resetFixtureStore,
  type FixtureEnv,
} from "./store.ts";

export const SCENARIO_COOKIE = "streamist_preview_scenario";
export const PROFILE_COOKIE = "streamist_fixture_profile";

let activeScenarioFallback = defaultPreviewScenarioId;

export function setActiveScenarioFallback(scenarioId: string): void {
  activeScenarioFallback = scenarioId;
}

function parseCookie(header: string | null, name: string): string | null {
  if (!header) {
    return null;
  }
  const match = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`, "u").exec(header);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

function resolveProfile(cookieHeader: string | null): FixtureProfileId {
  const value = parseCookie(cookieHeader, PROFILE_COOKIE);
  return isFixtureProfileId(value) ? value : "standard";
}

function resolveScenario(cookieHeader: string | null): PreviewScenario {
  const id = parseCookie(cookieHeader, SCENARIO_COOKIE) ?? activeScenarioFallback;
  return (
    previewScenarios.find((scenario) => scenario.id === id) ??
    previewScenarios.find((scenario) => scenario.id === defaultPreviewScenarioId)!
  );
}

function matchesFault(fault: PreviewFault, method: string, pathname: string): boolean {
  if (fault.method && fault.method.toUpperCase() !== method.toUpperCase()) {
    return false;
  }
  return typeof fault.path === "string" ? fault.path === pathname : fault.path.test(pathname);
}

export function createFixtureApp() {
  const app = new Hono<FixtureEnv>();

  app.use("*", async (c, next) => {
    const cookieHeader = c.req.header("cookie") ?? null;
    const profile = resolveProfile(cookieHeader);
    const scenario = resolveScenario(cookieHeader);
    c.set("profile", profile);
    c.set("scenario", scenario);
    c.set("state", getFixtureProfileState(profile, scenario));
    c.set("account", getFixtureAccountState(scenario));

    const matchedFault = scenario.faults?.find((fault) =>
      matchesFault(fault, c.req.method, c.req.path),
    );
    if (matchedFault) {
      if (matchedFault.delayMs && matchedFault.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, matchedFault.delayMs));
      }
      return fail(c, matchedFault.status, matchedFault.code, matchedFault.message);
    }

    await next();
    return undefined;
  });

  app.post("/api/__fixtures/reset", (c) => {
    resetFixtureStore();
    return ok(c, { reset: true });
  });

  app.route("/media", mediaRoutes);
  app.route("/oauth", oauthRoutes);
  app.route("/api/auth", authRoutes);
  app.route("/api/media", mediaApiRoutes);
  app.route("/api/plays", playRoutes);
  app.route("/api", libraryRoutes);
  app.route("/api/manage", accountRoutes);
  app.route("/api/manage/library", trashRoutes);
  app.route("/api/manage/instance", instanceRoutes);

  app.notFound((c) => fail(c, 404, "NOT_FOUND", "Not found"));

  return app;
}

export const fixtureApp = createFixtureApp();
