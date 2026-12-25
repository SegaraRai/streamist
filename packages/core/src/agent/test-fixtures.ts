import { heldScopes } from "../scopes.ts";
import { searchReadings } from "../search/index.ts";
import { agentToolHandlers } from "./agent-tool-runner.ts";

/** Every tool over an API that `answer` plays, and the requests that reached it. */
export function handlers(answer: (path: string) => Response) {
  const requests: { path: string; method: string | undefined; body: unknown }[] = [];
  const tools = agentToolHandlers({
    async fetch(path, init) {
      requests.push({
        path,
        method: init.method,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return answer(path);
    },
    userId: "01934c3a-0000-7000-8000-000000000001",
    newId: () => "01934c3a-0000-7000-8000-000000000003",
    searchReadings: () => searchReadings,
    scopes: heldScopes({ owner: true, browser: false }),
    previewSecret: "secret",
  });
  return {
    tools,
    requests,
  };
}
