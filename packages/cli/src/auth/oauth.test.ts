import { expect, it } from "vite-plus/test";

import { browserSession } from "./oauth.ts";

it("rotates credentials on resume and rejects redirects", async () => {
  const saved: string[] = [];
  const session = browserSession(
    new URL("https://test.example"),
    async (url, init) => {
      expect(new Request(url).url).toBe("https://test.example/oauth/token");
      expect(init?.redirect).toBe("error");
      return Response.json({
        access_token: "a".repeat(43),
        refresh_token: "b".repeat(64),
        expires_in: 600,
      });
    },
    async (token) => {
      saved.push(token);
    },
  );
  await session.resume("c".repeat(64));
  expect(await session.access()).toBe("a".repeat(43));
  expect(saved).toEqual(["b".repeat(64)]);
});
