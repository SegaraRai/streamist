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
 * DPoP proofs at the token endpoint (RFC 9449). A client that sends one binds its grant's refresh
 * tokens to the key: renewing then needs a proof from the same key, so a refresh token copied
 * from the device's credential store is no use without the key, which the native apps keep in
 * hardware. Access tokens stay bearer tokens: they last ten minutes, and the players that send
 * them cannot sign each media request.
 */

/** How old a proof may be, and how far ahead of the server's clock. */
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
 * Checks a request's DPoP proof and names its key by thumbprint. A proof's `jti` is not
 * remembered: the token endpoint consumes a single-use code or refresh token with each one, so a
 * replayed proof gains nothing.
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

/** The DPoP algorithms to advertise: those this runtime can verify. */
export function advertisedDpopAlgorithms(): Promise<(typeof DPOP_ALGORITHMS)[number][]> {
  return availableAlgorithms(DPOP_ALGORITHMS);
}
