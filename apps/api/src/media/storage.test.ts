import { expect, it } from "vite-plus/test";

import type { Env } from "../env.ts";
import { attachmentDisposition, createR2Signer } from "./storage.ts";

it("builds an attachment header with an ASCII fallback and the UTF-8 name", () => {
  expect(attachmentDisposition('夜に "駆ける".flac')).toBe(
    `attachment; filename="__ _____.flac"; filename*=UTF-8''${encodeURIComponent('夜に "駆ける".flac')}`,
  );
  expect(attachmentDisposition("a/b\\c\n.mp3")).toBe(
    "attachment; filename=\"a_b_c_.mp3\"; filename*=UTF-8''a_b_c_.mp3",
  );
});

it("signs downloads with response header overrides", async () => {
  const sign = createR2Signer({
    R2_ACCOUNT_ID: "account",
    R2_BUCKET_NAME: "bucket",
    R2_ACCESS_KEY_ID: "key",
    R2_SECRET_ACCESS_KEY: "secret",
  } as Env);
  const url = new URL(
    await sign("users/a/b.flac", "GET", {
      expiresSeconds: 900,
      responseContentDisposition: attachmentDisposition("b.flac"),
      responseContentType: "audio/flac",
    }),
  );
  expect(url.host).toBe("account.r2.cloudflarestorage.com");
  expect(url.pathname).toBe("/bucket/users/a/b.flac");
  expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
  expect(url.searchParams.get("response-content-type")).toBe("audio/flac");
  expect(url.searchParams.get("response-content-disposition")).toContain("attachment;");
  expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/u);
});
