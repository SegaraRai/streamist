import { expect, it } from "vite-plus/test";

import { encodeRfc3986, presignS3Url } from "./sigv4.ts";

it("percent-encodes RFC 3986 reserved characters while keeping unreserved characters intact", () => {
  expect(encodeRfc3986("AZaz09-_.~")).toBe("AZaz09-_.~");
  expect(encodeRfc3986("a b!c'd(e)f*g")).toBe("a%20b%21c%27d%28e%29f%2Ag");
});

it("matches the official AWS S3 SigV4 presigned URL test vector", async () => {
  const signed = await presignS3Url({
    method: "GET",
    url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    region: "us-east-1",
    expiresSeconds: 86400,
    now: new Date("2013-05-24T00:00:00Z"),
  });
  const url = new URL(signed);
  expect(url.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
  expect(url.searchParams.get("X-Amz-Credential")).toBe(
    "AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request",
  );
  expect(url.searchParams.get("X-Amz-Date")).toBe("20130524T000000Z");
  expect(url.searchParams.get("X-Amz-Expires")).toBe("86400");
  expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
  expect(url.searchParams.get("X-Amz-Signature")).toBe(
    "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
  );
});
