import { describe, expect, it } from "vite-plus/test";

import { cacheableMediaResponse } from "./offline-media";

describe("cacheableMediaResponse", () => {
  it("normalizes a complete byte-range response for the Cache API", async () => {
    const response = new Response("audio", {
      status: 206,
      headers: {
        "content-range": "bytes 0-4/5",
        "content-length": "5",
        "content-type": "audio/webm; codecs=opus",
      },
    });

    const normalized = cacheableMediaResponse(response, 5);

    expect(normalized.status).toBe(200);
    expect(normalized.headers.get("content-range")).toBeNull();
    expect(normalized.headers.get("content-length")).toBe("5");
    expect(normalized.headers.get("content-type")).toBe("audio/webm; codecs=opus");
    expect(await normalized.text()).toBe("audio");
  });
});
