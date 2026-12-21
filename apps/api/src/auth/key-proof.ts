import { structuredLog } from "../ops/observability.ts";
import { base64Url } from "../utils.ts";

/**
 * Proofs of possession: compact JWS signed by a key the client holds and names in the header, as
 * Device Bound Session Credentials (`dbsc+jwt`) and DPoP (`dpop+jwt`) send them.
 */

export type KeyAlgorithm =
  | "ML-DSA-87"
  | "ML-DSA-65"
  | "ML-DSA-44"
  | "ES512"
  | "ES384"
  | "ES256"
  | "RS256";

/** Public JWK members kept for verification, including RFC 9964 AKP (`pub`). */
export type PublicJwk = JsonWebKey & { pub?: string };

/** The public members of a client's key, as stored. */
export interface PublicKey {
  alg: KeyAlgorithm;
  jwk: PublicJwk;
}

export interface KeyProof {
  header: {
    typ?: unknown;
    alg?: unknown;
    jwk?: unknown;
  };
  payload: Record<string, unknown>;
  signingInput: Uint8Array;
  signature: Uint8Array;
}

const PRIVATE_JWK_MEMBERS = ["d", "priv", "p", "q", "dp", "dq", "qi"] as const;

const ML_DSA_PUBLIC_KEY_BYTES = {
  __proto__: null,
  "ML-DSA-87": 2_592,
  "ML-DSA-65": 1_952,
  "ML-DSA-44": 1_312,
} as const satisfies Readonly<Record<Extract<KeyAlgorithm, `ML-DSA-${number}`>, number>> & {
  __proto__: null;
};

const SIGNATURE_BYTES = {
  __proto__: null,
  "ML-DSA-87": 4_627,
  "ML-DSA-65": 3_309,
  "ML-DSA-44": 2_420,
  ES512: 132,
  ES384: 96,
  ES256: 64,
  RS256: null,
} as const satisfies Readonly<Record<KeyAlgorithm, number | null>> & { __proto__: null };

const VERIFY_ALGORITHMS = {
  __proto__: null,
  "ML-DSA-87": {
    import: {
      name: "ML-DSA-87" as const,
    },
    verify: {
      name: "ML-DSA-87" as const,
    },
  },
  "ML-DSA-65": {
    import: {
      name: "ML-DSA-65" as const,
    },
    verify: {
      name: "ML-DSA-65" as const,
    },
  },
  "ML-DSA-44": {
    import: {
      name: "ML-DSA-44" as const,
    },
    verify: {
      name: "ML-DSA-44" as const,
    },
  },
  ES512: {
    import: {
      name: "ECDSA" as const,
      namedCurve: "P-521" as const,
    },
    verify: {
      name: "ECDSA" as const,
      hash: "SHA-512" as const,
    },
  },
  ES384: {
    import: {
      name: "ECDSA" as const,
      namedCurve: "P-384" as const,
    },
    verify: {
      name: "ECDSA" as const,
      hash: "SHA-384" as const,
    },
  },
  ES256: {
    import: {
      name: "ECDSA" as const,
      namedCurve: "P-256" as const,
    },
    verify: {
      name: "ECDSA" as const,
      hash: "SHA-256" as const,
    },
  },
  RS256: {
    import: {
      name: "RSASSA-PKCS1-v1_5" as const,
      hash: "SHA-256" as const,
    },
    verify: {
      name: "RSASSA-PKCS1-v1_5" as const,
    },
  },
} as const satisfies Readonly<
  Record<
    KeyAlgorithm,
    {
      import: object;
      verify: object;
    }
  >
> & {
  __proto__: null;
};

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
 * The public members of a key a client offers, or null when the protocol does not accept it:
 * an AKP key for ML-DSA-65, P-384 for ES384, P-256 for ES256, or RSA >= 2048 bits for RS256.
 * Rejects JWKs carrying any private key material.
 */
export function publicKey(
  alg: unknown,
  jwk: unknown,
  allowed: readonly KeyAlgorithm[],
): PublicKey | null {
  if (
    typeof alg !== "string" ||
    !(allowed as readonly string[]).includes(alg) ||
    !jwk ||
    typeof jwk !== "object" ||
    Array.isArray(jwk)
  ) {
    return null;
  }
  const key = jwk as Record<string, unknown>;
  if (PRIVATE_JWK_MEMBERS.some((member) => member in key)) {
    return null;
  }
  if (
    (alg === "ML-DSA-87" || alg === "ML-DSA-65" || alg === "ML-DSA-44") &&
    key.kty === "AKP" &&
    key.alg === alg &&
    byteLength(key.pub) === ML_DSA_PUBLIC_KEY_BYTES[alg]
  ) {
    return {
      alg,
      jwk: {
        alg,
        kty: "AKP",
        pub: key.pub as string,
      },
    };
  }
  if (
    alg === "ES512" &&
    key.kty === "EC" &&
    key.crv === "P-521" &&
    byteLength(key.x) === 66 &&
    byteLength(key.y) === 66
  ) {
    return {
      alg,
      jwk: {
        kty: "EC",
        crv: "P-521",
        x: key.x as string,
        y: key.y as string,
      },
    };
  }
  if (
    alg === "ES384" &&
    key.kty === "EC" &&
    key.crv === "P-384" &&
    byteLength(key.x) === 48 &&
    byteLength(key.y) === 48
  ) {
    return {
      alg,
      jwk: {
        kty: "EC",
        crv: "P-384",
        x: key.x as string,
        y: key.y as string,
      },
    };
  }
  if (
    alg === "ES256" &&
    key.kty === "EC" &&
    key.crv === "P-256" &&
    byteLength(key.x) === 32 &&
    byteLength(key.y) === 32
  ) {
    return {
      alg,
      jwk: {
        kty: "EC",
        crv: "P-256",
        x: key.x as string,
        y: key.y as string,
      },
    };
  }
  if (alg === "RS256" && key.kty === "RSA" && byteLength(key.n) >= 256 && byteLength(key.e) > 0) {
    return {
      alg,
      jwk: {
        kty: "RSA",
        n: key.n as string,
        e: key.e as string,
      },
    };
  }
  return null;
}

/** A key stored as JSON by `publicKey`, or null when it no longer reads as an allowed key. */
export function storedPublicKey(
  value: string | null,
  allowed: readonly KeyAlgorithm[],
): PublicKey | null {
  if (!value) {
    return null;
  }
  try {
    const stored = JSON.parse(value) as { alg?: unknown; jwk?: unknown };
    return publicKey(stored.alg, stored.jwk, allowed);
  } catch {
    return null;
  }
}

/**
 * Why a proof was refused. `import-failed` and `verify-threw` mean the runtime could not check the
 * signature at all, which is the server's fault rather than the client's: a runtime that drops or
 * changes an algorithm (ML-DSA rests on a draft Web Crypto API) shows up as these.
 */
export type ProofRejection =
  | "malformed"
  | "key"
  | "claims"
  | "algorithm-mismatch"
  | "signature-length"
  | "signature"
  | "import-failed"
  | "verify-threw";

export type ProofCheck =
  | {
      ok: true;
    }
  | {
      ok: false;
      reason: ProofRejection;
      errorMessage?: string;
    };

const RUNTIME_REJECTIONS: ReadonlySet<ProofRejection> = new Set(["import-failed", "verify-threw"]);

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** Checks that the proof is signed by the key with the key's algorithm, and why not. */
export async function checkProof(proof: KeyProof, key: PublicKey): Promise<ProofCheck> {
  if (proof.header.alg !== key.alg) {
    return {
      ok: false,
      reason: "algorithm-mismatch",
    };
  }
  const expectedSignatureBytes = SIGNATURE_BYTES[key.alg];
  if (expectedSignatureBytes != null && proof.signature.length !== expectedSignatureBytes) {
    return {
      ok: false,
      reason: "signature-length",
    };
  }
  const algorithm = VERIFY_ALGORITHMS[key.alg];
  let cryptoKey: CryptoKey;
  try {
    cryptoKey = await crypto.subtle.importKey("jwk", key.jwk, algorithm.import, false, ["verify"]);
  } catch (error) {
    return {
      ok: false,
      reason: "import-failed",
      errorMessage: errorText(error),
    };
  }
  try {
    const valid = await crypto.subtle.verify(
      algorithm.verify,
      cryptoKey,
      proof.signature as Uint8Array<ArrayBuffer>,
      proof.signingInput as Uint8Array<ArrayBuffer>,
    );
    if (!valid) {
      return {
        ok: false,
        reason: "signature",
      };
    }
    return {
      ok: true,
    };
  } catch (error) {
    return {
      ok: false,
      reason: "verify-threw",
      errorMessage: errorText(error),
    };
  }
}

/** Whether the proof is signed by the key with the key's algorithm. */
export async function verifyProof(proof: KeyProof, key: PublicKey): Promise<boolean> {
  return (await checkProof(proof, key)).ok;
}

/**
 * Logs a refused proof: as an error when the runtime could not check it, else as a warning. Keys,
 * proofs and challenges stay out of the log.
 */
export function logProofRejection(
  protocol: "dpop" | "dbsc",
  reason: ProofRejection,
  fields: {
    alg?: unknown;
    errorMessage?: string | undefined;
    clientId?: string | null;
  } = {},
): void {
  const runtime = RUNTIME_REJECTIONS.has(reason);
  const line = structuredLog(runtime ? "error" : "warn", "auth.proof_rejected", {
    protocol,
    errorCode: reason,
    alg: typeof fields.alg === "string" ? fields.alg.slice(0, 32) : undefined,
    clientId: fields.clientId ?? undefined,
    errorMessage: fields.errorMessage,
  });
  if (runtime) {
    console.error(line);
  } else {
    console.warn(line);
  }
}

let availability: Promise<ReadonlySet<KeyAlgorithm>> | undefined;

async function algorithmAvailable(alg: KeyAlgorithm): Promise<boolean> {
  const algorithm = VERIFY_ALGORITHMS[alg];
  const subtle = crypto.subtle as SubtleCrypto & {
    supports?: (operation: string, algorithm: object) => boolean;
  };
  if (typeof subtle.supports === "function") {
    try {
      return (
        subtle.supports("importKey", algorithm.import) &&
        subtle.supports("verify", algorithm.verify)
      );
    } catch {
      return false;
    }
  }
  // Without SubtleCrypto.supports, a runtime that does not know the algorithm refuses to
  // generate a key for it either.
  try {
    await crypto.subtle.generateKey(algorithm.import as AlgorithmIdentifier, false, ["verify"]);
    return true;
  } catch (error) {
    return !(error instanceof DOMException && error.name === "NotSupportedError");
  }
}

/**
 * The algorithms this runtime can verify, checked once per isolate, so that metadata never
 * offers one whose proofs would all be refused. Each one missing is logged once, as an error.
 */
export async function availableAlgorithms<const T extends KeyAlgorithm>(
  candidates: readonly T[],
): Promise<T[]> {
  availability ??= (async () => {
    const all = Object.keys(VERIFY_ALGORITHMS) as KeyAlgorithm[];
    const results = await Promise.all(
      all.map(async (alg) => [alg, await algorithmAvailable(alg)] as const),
    );
    for (const [alg, available] of results) {
      if (!available) {
        console.error(
          structuredLog("error", "auth.algorithm_unavailable", {
            alg,
          }),
        );
      }
    }
    return new Set(results.filter(([, available]) => available).map(([alg]) => alg));
  })();
  const available = await availability;
  return candidates.filter((alg) => available.has(alg));
}

/**
 * The key's JWK SHA-256 thumbprint (RFC 7638 / RFC 9964 §5.2 for AKP), which DPoP names a key by.
 */
export async function jwkThumbprint(key: PublicKey): Promise<string> {
  const { jwk } = key;
  // Required members only, in lexicographic order, without whitespace.
  const members = {
    __proto__: null,
    AKP: {
      alg: jwk.alg,
      kty: jwk.kty,
      pub: jwk.pub,
    },
    EC: {
      crv: jwk.crv,
      kty: jwk.kty,
      x: jwk.x,
      y: jwk.y,
    },
    RSA: {
      e: jwk.e,
      kty: jwk.kty,
      n: jwk.n,
    },
  }[jwk.kty ?? ""];
  if (!members) {
    // unreachable
    throw new TypeError("Unknown key type");
  }
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(members)),
  );
  return base64Url(new Uint8Array(digest));
}
