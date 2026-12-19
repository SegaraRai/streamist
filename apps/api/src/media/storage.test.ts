import { expect, it } from "vite-plus/test";

import type { Env } from "../env.ts";
import { attachmentDisposition, createR2Signer } from "./storage.ts";

const r2Env = {
  R2_ACCOUNT_ID: "account",
  R2_BUCKET_NAME: "bucket",
  R2_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
  R2_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
} as Env;

it("builds an attachment header with an ASCII fallback and the UTF-8 name", () => {
  expect(attachmentDisposition('夜に "駆ける".flac')).toBe(
    `attachment; filename="__ _____.flac"; filename*=UTF-8''${encodeURIComponent('夜に "駆ける".flac')}`,
  );
  expect(attachmentDisposition("a/b\\c\n.mp3")).toBe(
    "attachment; filename=\"a_b_c_.mp3\"; filename*=UTF-8''a_b_c_.mp3",
  );
});

it("signs downloads with response header overrides and RFC 3986 special characters", async () => {
  const sign = createR2Signer(r2Env);
  const signed = await sign("users/a/b (1)!'*.flac", "GET", {
    expiresSeconds: 900,
    responseContentDisposition: attachmentDisposition('夜に "駆ける".flac'),
    responseContentType: "audio/flac",
    now: new Date("2026-01-02T03:04:05Z"),
  });
  const url = new URL(signed);
  expect(url.host).toBe("account.r2.cloudflarestorage.com");
  expect(url.pathname).toBe("/bucket/users/a/b%20%281%29%21%27%2A.flac");
  expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
  expect(url.searchParams.get("response-content-type")).toBe("audio/flac");
  expect(url.searchParams.get("response-content-disposition")).toContain("attachment;");
  expect(url.searchParams.get("X-Amz-Signature")).toBe(
    "295a910957034c18c499170449d38de0974da6de04ae96d9778fd92f8889b90a",
  );
});

it("signs multipart PUT requests with uploadId and partNumber", async () => {
  const sign = createR2Signer(r2Env);
  const signed = await sign("uploads/u1/file.flac", "PUT", {
    uploadId: "abc~123",
    partNumber: 2,
    now: new Date("2026-01-02T03:04:05Z"),
  });
  const url = new URL(signed);
  expect(url.pathname).toBe("/bucket/uploads/u1/file.flac");
  expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
  expect(url.searchParams.get("uploadId")).toBe("abc~123");
  expect(url.searchParams.get("partNumber")).toBe("2");
  expect(url.searchParams.get("X-Amz-Signature")).toBe(
    "9f16c85fb4a5caa5f0d7d98481a2cb6bac318e15c3fa344f1472de43fba1cc04",
  );
});

it("throws when R2 S3 credentials are missing", () => {
  expect(() => createR2Signer({} as Env)).toThrow("R2 S3 credentials are not configured");
});
