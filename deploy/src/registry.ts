// Copies a container image between registries over the OCI distribution API, so that a deployment
// needs no Docker.

import { createHash } from "node:crypto";

const INDEX_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
];
const MANIFEST_TYPES = [
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
];

export interface Repository {
  /** Base URL of the registry API (e.g., `https://registry.cloudflare.com`). */
  origin: string;
  name: string;
  /** The `Authorization` header. */
  authorization: string;
}

interface Descriptor {
  digest: string;
  platform?: {
    architecture: string;
    os: string;
  };
}

interface Manifest {
  mediaType?: string;
  manifests?: Descriptor[];
  config?: Descriptor;
  layers?: Descriptor[];
}

const digestOf = (bytes: Uint8Array) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

async function request(
  repository: Repository,
  path: string,
  init: RequestInit = {},
  accepted: readonly number[] = [],
): Promise<Response> {
  const url = new URL(path, `${repository.origin}/v2/${repository.name}/`);
  const headers = new Headers(init.headers);
  // A registry may redirect blob uploads to another host; do not forward registry credentials to it.
  if (url.origin === new URL(repository.origin).origin) {
    headers.set("authorization", repository.authorization);
  }
  const response = await fetch(url, {
    ...init,
    headers,
  });
  if (!response.ok && !accepted.includes(response.status)) {
    throw new Error(
      `${init.method ?? "GET"} ${url.origin}${url.pathname} returned ${String(response.status)}`,
    );
  }
  return response;
}

async function fetchManifest(repository: Repository, reference: string) {
  const response = await request(repository, `manifests/${reference}`, {
    headers: {
      accept: [...INDEX_TYPES, ...MANIFEST_TYPES].join(", "),
    },
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (reference.startsWith("sha256:") && digestOf(bytes) !== reference) {
    throw new Error(`Manifest ${reference} does not match its digest`);
  }
  const manifest = JSON.parse(new TextDecoder().decode(bytes)) as Manifest;
  const mediaType = manifest.mediaType ?? response.headers.get("content-type") ?? "";
  return { bytes, manifest, mediaType };
}

/** Returns the digest for `tag`, or null if the tag does not exist in the repository. */
export async function taggedDigest(repository: Repository, tag: string): Promise<string | null> {
  const response = await request(
    repository,
    `manifests/${tag}`,
    {
      method: "HEAD",
      headers: {
        accept: [...INDEX_TYPES, ...MANIFEST_TYPES].join(", "),
      },
    },
    [404],
  );
  return response.ok ? response.headers.get("docker-content-digest") : null;
}

/** Copies the linux/amd64 image at `reference`, tags it and returns its digest. */
export async function copyImage(
  source: Repository,
  reference: string,
  target: Repository,
  tag: string,
): Promise<string> {
  let image = await fetchManifest(source, reference);
  if (image.manifest.manifests) {
    const platform = image.manifest.manifests.find(
      (entry) => entry.platform?.os === "linux" && entry.platform.architecture === "amd64",
    );
    if (!platform) {
      throw new Error(`${source.name} has no linux/amd64 image`);
    }
    image = await fetchManifest(source, platform.digest);
  }
  const { config, layers } = image.manifest;
  if (!config || !layers) {
    throw new Error(`${source.name} has an unsupported manifest`);
  }
  for (const digest of new Set([config, ...layers].map((blob) => blob.digest))) {
    const existing = await request(
      target,
      `blobs/${digest}`,
      {
        method: "HEAD",
      },
      [404],
    );
    if (existing.ok) {
      continue;
    }
    const blob = new Uint8Array(await (await request(source, `blobs/${digest}`)).arrayBuffer());
    if (digestOf(blob) !== digest) {
      throw new Error(`Blob ${digest} does not match its digest`);
    }
    const upload = await request(target, "blobs/uploads/", {
      method: "POST",
    });
    const location = upload.headers.get("location");
    if (!location) {
      throw new Error(`${target.origin} returned no upload location`);
    }
    const url = new URL(location, target.origin);
    url.searchParams.set("digest", digest);
    await request(target, url.href, {
      method: "PUT",
      headers: {
        "content-type": "application/octet-stream",
      },
      body: blob,
    });
  }
  const digest = digestOf(image.bytes);
  await request(target, `manifests/${tag}`, {
    method: "PUT",
    headers: {
      "content-type": image.mediaType,
    },
    body: image.bytes,
  });
  return digest;
}

/** A public Docker Hub repository, with an anonymous pull token. */
export async function dockerHub(name: string): Promise<Repository> {
  const response = await fetch(
    `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${name}:pull`,
  );
  if (!response.ok) {
    throw new Error(`Docker Hub returned ${String(response.status)} for a pull token`);
  }
  const { token } = (await response.json()) as { token: string };
  return {
    origin: "https://registry-1.docker.io",
    name,
    authorization: `Bearer ${token}`,
  };
}
