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
      null,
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
      "bytes=0-4",
      objectWithReturnedRange(),
      "audio/webm; codecs=opus",
      true,
    );

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 0-4/5");
    expect(response.headers.get("content-length")).toBe("5");
  });

  it("keeps media from running as a page on the app's origin", () => {
    const response = mediaObjectResponse(null, objectWithReturnedRange(), "image/png", true);

    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(response.headers.get("content-disposition")).toBeNull();
  });

  it("serves an original as an attachment under its name", () => {
    const response = mediaObjectResponse(
      null,
      objectWithReturnedRange(),
      "application/octet-stream",
      false,
      { filename: "notes.html" },
    );

    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("content-disposition")).toBe(
      `attachment; filename="notes.html"; filename*=UTF-8''notes.html`,
    );
  });
});
