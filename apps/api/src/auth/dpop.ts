import {
  availableAlgorithms,
  checkProof,
  jwkThumbprint,
  logProofRejection,
  parseProof,
  publicKey,
  type ProofRejection,
} from "./key-proof.ts";

/**
 * DPoP proofs at the token endpoint (RFC 9449). Sending a proof binds the grant's refresh tokens
 * to the client's hardware-backed key so renewal requires a proof from the same key, rendering
 * copied refresh tokens unusable without the key. Access tokens remain short-lived (10 min) bearer
 * tokens because media players cannot sign every media request.
 */

/** Maximum allowed age of a DPoP proof (`iat`) in seconds. */
const PROOF_MAX_AGE_SECONDS = 5 * 60;

const PROOF_MAX_SKEW_SECONDS = 60;

export const DPOP_ALGORITHMS = [
  "ML-DSA-87",
  "ML-DSA-65",
  "ML-DSA-44",
  "ES512",
  "ES384",
  "ES256",
  "RS256",
] as const;

export type DpopProof =
  | {
      kind: "absent";
    }
  | {
      kind: "invalid";
      reason: ProofRejection;
      alg?: string;
    }
  | {
      kind: "valid";
      jkt: string;
    };

function withoutQuery(value: string): string | null {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

/**
 * Validates a request's DPoP proof and returns its JWK thumbprint. Proof `jti` values are not
 * tracked because a proof is useless without the authorization code or refresh token sent with it,
 * which works only once, or for a refresh token until the device uses its replacement.
 */
export async function dpopProof(request: Request, now = Date.now()): Promise<DpopProof> {
  const value = request.headers.get("dpop");
  if (value === null) {
    return {
      kind: "absent",
    };
  }
  // Repeated headers arrive joined by commas, which a compact JWS never holds.
  const proof = parseProof(value, "dpop+jwt");
  const alg = typeof proof?.header.alg === "string" ? proof.header.alg.slice(0, 32) : undefined;
  const invalid = (reason: ProofRejection, errorMessage?: string): DpopProof => {
    logProofRejection("dpop", reason, {
      alg,
      errorMessage,
    });
    return {
      kind: "invalid",
      reason,
      ...(alg ? { alg } : {}),
    };
  };
  if (!proof) {
    return invalid("malformed");
  }
  const key = publicKey(proof.header.alg, proof.header.jwk, DPOP_ALGORITHMS);
  if (!key) {
    return invalid("key");
  }
  const { jti, htm, htu, iat } = proof.payload;
  const age = now / 1_000 - (typeof iat === "number" ? iat : Number.NaN);
  if (
    typeof jti !== "string" ||
    jti.length === 0 ||
    jti.length > 256 ||
    htm !== request.method ||
    typeof htu !== "string" ||
    withoutQuery(htu) !== withoutQuery(request.url) ||
    !(age <= PROOF_MAX_AGE_SECONDS && age >= -PROOF_MAX_SKEW_SECONDS)
  ) {
    return invalid("claims");
  }
  const checked = await checkProof(proof, key);
  if (!checked.ok) {
    return invalid(checked.reason, checked.errorMessage);
  }
  return {
    kind: "valid",
    jkt: await jwkThumbprint(key),
  };
}

/** Returns the subset of DPoP algorithms that the current runtime can verify. */
export function advertisedDpopAlgorithms(): Promise<(typeof DPOP_ALGORITHMS)[number][]> {
  return availableAlgorithms(DPOP_ALGORITHMS);
}
