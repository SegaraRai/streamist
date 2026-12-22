import { expect, it } from "vite-plus/test";

import { rangeResponse } from "./range-response.ts";

const saved = () =>
  new Response("0123456789", {
    headers: { "content-type": "audio/webm", "content-length": "10" },
  });

it.each([
  ["bytes=0-", "0123456789", "bytes 0-9/10"],
  ["bytes=4-", "456789", "bytes 4-9/10"],
  ["bytes=2-5", "2345", "bytes 2-5/10"],
  ["bytes=8-99", "89", "bytes 8-9/10"],
  ["bytes=-3", "789", "bytes 7-9/10"],
])("answers %s with that part of the file", async (range, body, contentRange) => {
  const response = await rangeResponse(range, saved());
  expect(response.status).toBe(206);
  expect(response.headers.get("content-range")).toBe(contentRange);
  expect(response.headers.get("content-length")).toBe(String(body.length));
  expect(response.headers.get("content-type")).toBe("audio/webm");
  expect(await response.text()).toBe(body);
});

it("answers with the whole file without a usable range", async () => {
  for (const range of [null, "bytes=-", "bytes=0-1,4-5", "items=0-1"]) {
    const response = await rangeResponse(range, saved());
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("0123456789");
  }
});

it("refuses a range past the end", async () => {
  const response = await rangeResponse("bytes=10-", saved());
  expect(response.status).toBe(416);
  expect(response.headers.get("content-range")).toBe("bytes */10");
});
