import { createHash } from "node:crypto";

import { afterEach, expect, it, vi } from "vite-plus/test";

import { copyImage, taggedDigest, type Repository } from "./registry.ts";

const digest = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const blobs = new Map(["config", "layer"].map((text) => [digest(text), text]));
const manifest = JSON.stringify({
  mediaType: "application/vnd.oci.image.manifest.v1+json",
  config: { digest: digest("config") },
  layers: [{ digest: digest("layer") }, { digest: digest("layer") }],
});
const index = JSON.stringify({
  mediaType: "application/vnd.oci.image.index.v1+json",
  manifests: [
    { digest: digest("attestation"), platform: { os: "unknown", architecture: "unknown" } },
    { digest: digest(manifest), platform: { os: "linux", architecture: "amd64" } },
  ],
});

const source: Repository = { origin: "https://source", name: "a/b", authorization: "Bearer s" };
const target: Repository = { origin: "https://target", name: "c/d", authorization: "Basic t" };

/** Mock source and target registries where the target redirects blob uploads to another host. */
function registries(tampered = false) {
  const stored = new Map<string, string>();
  const uploads: {
    host: string;
    authorization: string | null;
  }[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit = {}) => {
    const key = url.pathname.replace(/^\/v2\/\w+\/\w+\//u, "");
    if (url.host === "source") {
      const body =
        { "manifests/tag": index, [`manifests/${digest(manifest)}`]: manifest }[key] ??
        blobs.get(key.replace("blobs/", ""));
      return body
        ? new Response(tampered ? `${body} ` : body)
        : new Response(null, { status: 404 });
    }
    if (init.method === "POST") {
      return new Response(null, { status: 202, headers: { location: "https://uploads/1?s=2" } });
    }
    if (init.method === "PUT") {
      const body = new TextDecoder().decode(init.body as Uint8Array);
      if (url.host === "uploads") {
        uploads.push({
          host: url.host,
          authorization: new Headers(init.headers).get("authorization"),
        });
        stored.set(`blobs/${url.searchParams.get("digest") ?? ""}`, body);
      } else {
        stored.set(key, body);
      }
      return new Response(null, { status: 201 });
    }
    const body = stored.get(key);
    return new Response(null, {
      status: body === undefined ? 404 : 200,
      headers: body === undefined ? {} : { "docker-content-digest": digest(body) },
    });
  });
  return { stored, uploads };
}

afterEach(() => vi.unstubAllGlobals());

it("copies the linux/amd64 image with its digest", async () => {
  const { stored, uploads } = registries();
  expect(await taggedDigest(target, "tag")).toBeNull();
  expect(await copyImage(source, "tag", target, "tag")).toBe(digest(manifest));
  expect(stored.get("manifests/tag")).toBe(manifest);
  expect([...stored.keys()].filter((key) => key.startsWith("blobs/"))).toHaveLength(2);
  expect(await taggedDigest(target, "tag")).toBe(digest(manifest));
  // Registry credentials must not be forwarded to the redirected upload host.
  expect(uploads.every(({ authorization }) => authorization === null)).toBe(true);
});

it("copies only the blobs the registry lacks", async () => {
  const { stored, uploads } = registries();
  stored.set(`blobs/${digest("config")}`, "config");
  await copyImage(source, "tag", target, "tag");
  expect(uploads).toHaveLength(1);
});

it("refuses content that does not match its digest", async () => {
  registries(true);
  await expect(copyImage(source, "tag", target, "tag")).rejects.toThrow("does not match");
});
