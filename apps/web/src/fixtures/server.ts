import type { RequestEvent } from "@sveltejs/kit";

import { previewScenarios } from "./scenarios.ts";
import { fixtureApp, SCENARIO_COOKIE, setActiveScenarioFallback } from "./server/app.ts";

export const fixturesEnabled = true as const;

const HANDLED_PREFIXES = ["/api/", "/media/fixtures/", "/oauth/request/"];

export function prepareFixtureRequest(event: RequestEvent): void {
  const chosen = event.url.searchParams.get("preview");
  if (chosen && previewScenarios.some((scenario) => scenario.id === chosen)) {
    setActiveScenarioFallback(chosen);
    event.cookies.set(SCENARIO_COOKIE, chosen, {
      path: "/",
      httpOnly: false,
      sameSite: "lax",
    });
  }
}

export async function fixtureApiRequest(request: Request, url: URL): Promise<Response | null> {
  if (!HANDLED_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    return null;
  }
  const routed = new Request(url, request);
  return fixtureApp.fetch(routed);
}
