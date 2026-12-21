import { base64Url } from "../utils.ts";

/**
 * Proofs of possession: compact JWS signed by a key the client holds and names in the header, as
 * Device Bound Session Credentials (`dbsc+jwt`) and DPoP (`dpop+jwt`) send them.
 */

export type KeyAlgorithm = "ES256" | "RS256";

/** The public members of a client's key, as stored. */
export interface PublicKey {
  alg: KeyAlgorithm;
  jwk: JsonWebKey;
}

export interface KeyProof {
  header: { typ?: unknown; alg?: unknown; jwk?: unknown };
  payload: Record<string, unknown>;
  signingInput: Uint8Array;
  signature: Uint8Array;
}

export function decodeBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/u.test(value)) {
    return null;
  }
  try {
    const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

function decodeJson(value: string): Record<string, unknown> | null {
  const bytes = decodeBase64Url(value);
  if (!bytes) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Splits a proof of the given `typ`; null when it is not a well-formed one. */
export function parseProof(jwt: string | undefined, typ: string): KeyProof | null {
  const parts = jwt?.split(".");
  if (parts?.length !== 3) {
    return null;
  }
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = decodeJson(headerPart);
  const payload = decodeJson(payloadPart);
  const signature = decodeBase64Url(signaturePart);
  if (!header || !payload || !signature || header.typ !== typ) {
    return null;
  }
  return {
    header,
    payload,
    signingInput: new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    signature,
  };
}

function byteLength(value: unknown): number {
  return typeof value === "string" ? (decodeBase64Url(value)?.length ?? 0) : 0;
}

/**
 * The public members of a key a client offers, or null when Streamist does not accept it: a P-256
 * key for ES256, or one of at least 2048 bits for RS256.
 */
export function publicKey(alg: unknown, jwk: unknown): PublicKey | null {
  if (!jwk || typeof jwk !== "object") {
    return null;
  }
  const key = jwk as Record<string, unknown>;
  if (
    alg === "ES256" &&
    key.kty === "EC" &&
    key.crv === "P-256" &&
    byteLength(key.x) === 32 &&
    byteLength(key.y) === 32
  ) {
    return { alg, jwk: { kty: "EC", crv: "P-256", x: key.x as string, y: key.y as string } };
  }
  if (alg === "RS256" && key.kty === "RSA" && byteLength(key.n) >= 256 && byteLength(key.e) > 0) {
    return { alg, jwk: { kty: "RSA", n: key.n as string, e: key.e as string } };
  }
  return null;
}

/** A key stored as JSON by `publicKey`, or null when it no longer reads as one. */
export function storedPublicKey(value: string | null): PublicKey | null {
  if (!value) {
    return null;
  }
  try {
    const stored = JSON.parse(value) as { alg?: unknown; jwk?: unknown };
    return publicKey(stored.alg, stored.jwk);
  } catch {
    return null;
  }
}

/** Whether the proof is signed by the key with the key's algorithm. */
export async function verifyProof(proof: KeyProof, key: PublicKey): Promise<boolean> {
  if (proof.header.alg !== key.alg) {
    return false;
  }
  const algorithm =
    key.alg === "ES256"
      ? {
          import: { name: "ECDSA", namedCurve: "P-256" },
          verify: { name: "ECDSA", hash: "SHA-256" },
        }
      : {
          import: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          verify: { name: "RSASSA-PKCS1-v1_5" },
        };
  try {
    const cryptoKey = await crypto.subtle.importKey("jwk", key.jwk, algorithm.import, false, [
      "verify",
    ]);
    return await crypto.subtle.verify(
      algorithm.verify,
      cryptoKey,
      proof.signature as Uint8Array<ArrayBuffer>,
      proof.signingInput as Uint8Array<ArrayBuffer>,
    );
  } catch {
    return false;
  }
}

/** The key's JWK SHA-256 thumbprint (RFC 7638), which DPoP names a key by. */
export async function jwkThumbprint(key: PublicKey): Promise<string> {
  const { jwk } = key;
  // Required members only, in lexicographic order, without whitespace.
  const members =
    jwk.kty === "EC"
      ? { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }
      : { e: jwk.e, kty: jwk.kty, n: jwk.n };
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(members)),
  );
  return base64Url(new Uint8Array(digest));
}
