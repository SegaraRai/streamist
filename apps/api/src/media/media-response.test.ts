import { describe, expect, it } from "vite-plus/test";

import { mediaObjectResponse } from "./media-response.ts";

function objectWithReturnedRange(): R2ObjectBody {
  return {
    body: new Blob(["audio"]).stream(),
    size: 5,
    range: { offset: 0, length: 5 },
    httpEtag: '"etag"',
    writeHttpMetadata() {},
  } as unknown as R2ObjectBody;
}

describe("mediaObjectResponse", () => {
  it("returns a full R2 object as 200 when the request has no Range header", () => {
    const response = mediaObjectResponse(
      new Request("https://example.test/media/audio/track"),
      objectWithReturnedRange(),
      "audio/webm; codecs=opus",
      true,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-range")).toBeNull();
    expect(response.headers.get("content-length")).toBe("5");
  });

  it("returns a ranged R2 object as 206 when the request has a Range header", () => {
    const response = mediaObjectResponse(
      new Request("https://example.test/media/audio/track", {
        headers: { range: "bytes=0-4" },
      }),
      objectWithReturnedRange(),
      "audio/webm; codecs=opus",
      true,
    );

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 0-4/5");
    expect(response.headers.get("content-length")).toBe("5");
  });
});
