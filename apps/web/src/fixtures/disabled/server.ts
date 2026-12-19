import type { RequestEvent } from "@sveltejs/kit";

export const fixturesEnabled = false as const;

export function prepareFixtureRequest(_event: RequestEvent): void {
  // Product builds never run fixture middleware.
}

export function fixtureApiRequest(_request: Request, _url: URL): Promise<Response | null> {
  return Promise.resolve(null);
}
