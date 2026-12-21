import { createHash } from "node:crypto";

import { describe, expect, it } from "vite-plus/test";

import { base64Url } from "../utils.ts";
import { DBSC_ALGORITHMS } from "./device-session.ts";
import { DPOP_ALGORITHMS } from "./dpop.ts";
import {
  availableAlgorithms,
  checkProof,
  jwkThumbprint,
  parseProof,
  publicKey,
  storedPublicKey,
  verifyProof,
  type KeyAlgorithm,
  type PublicJwk,
} from "./key-proof.ts";

const encode = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));

async function generateTestKey(alg: KeyAlgorithm) {
  const genParams = {
    "ML-DSA-87": {
      name: "ML-DSA-87" as const,
    },
    "ML-DSA-65": {
      name: "ML-DSA-65" as const,
    },
    "ML-DSA-44": {
      name: "ML-DSA-44" as const,
    },
    ES512: {
      name: "ECDSA" as const,
      namedCurve: "P-521" as const,
    },
    ES384: {
      name: "ECDSA" as const,
      namedCurve: "P-384" as const,
    },
    ES256: {
      name: "ECDSA",
      namedCurve: "P-256" as const,
    },
    RS256: {
      name: "RSASSA-PKCS1-v1_5" as const,
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
  }[alg];
  const pair = (await crypto.subtle.generateKey(genParams, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  return {
    pair,
    jwk: (await crypto.subtle.exportKey("jwk", pair.publicKey)) as PublicJwk,
    privateJwk: (await crypto.subtle.exportKey("jwk", pair.privateKey)) as Record<string, unknown>,
  };
}

async function sign(
  alg: KeyAlgorithm,
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
) {
  const signParams = {
    "ML-DSA-87": {
      name: "ML-DSA-87" as const,
    },
    "ML-DSA-65": {
      name: "ML-DSA-65" as const,
    },
    "ML-DSA-44": {
      name: "ML-DSA-44" as const,
    },
    ES512: {
      name: "ECDSA" as const,
      hash: "SHA-512" as const,
    },
    ES384: {
      name: "ECDSA" as const,
      hash: "SHA-384" as const,
    },
    ES256: {
      name: "ECDSA" as const,
      hash: "SHA-256" as const,
    },
    RS256: {
      name: "RSASSA-PKCS1-v1_5" as const,
    },
  }[alg];
  const input = `${encode(header)}.${encode(payload)}`;
  const signature = await crypto.subtle.sign(
    signParams,
    privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${base64Url(new Uint8Array(signature))}`;
}

describe("device key proofs", () => {
  it.each<KeyAlgorithm>([
    "ML-DSA-87",
    "ML-DSA-65",
    "ML-DSA-44",
    "ES512",
    "ES384",
    "ES256",
    "RS256",
  ])("verifies a %s proof signed by the key it carries", async (alg) => {
    const { pair, jwk } = await generateTestKey(alg);
    const jwt = await sign(
      alg,
      pair.privateKey,
      {
        typ: "dpop+jwt",
        alg,
        jwk,
      },
      {
        jti: "challenge",
      },
    );
    const proof = parseProof(jwt, "dpop+jwt");
    const key = proof && publicKey(proof.header.alg, proof.header.jwk, DPOP_ALGORITHMS);
    expect(proof?.payload.jti).toBe("challenge");
    expect(key?.alg).toBe(alg);
    expect(await verifyProof(proof!, key!)).toBe(true);
  });

  it("refuses a proof from another key, a tampered payload, wrong signature length, or another algorithm", async () => {
    for (const alg of ["ML-DSA-65", "ES384", "ES256"] as const) {
      const { pair, jwk } = await generateTestKey(alg);
      const other = await generateTestKey(alg);
      const header = {
        typ: "dpop+jwt",
        alg,
        jwk,
      };
      const key = publicKey(alg, jwk, DPOP_ALGORITHMS)!;

      const foreign = parseProof(
        await sign(alg, other.pair.privateKey, header, { jti: "c" }),
        "dpop+jwt",
      )!;
      expect(await verifyProof(foreign, key)).toBe(false);

      const [h, , s] = (await sign(alg, pair.privateKey, header, { jti: "c" })).split(".");
      const tampered = parseProof(`${h}.${encode({ jti: "other" })}.${s}`, "dpop+jwt")!;
      expect(await verifyProof(tampered, key)).toBe(false);

      const truncatedSig = parseProof(
        `${h}.${encode({ jti: "c" })}.${s!.slice(0, -4)}`,
        "dpop+jwt",
      )!;
      expect(await verifyProof(truncatedSig, key)).toBe(false);

      const relabeled = parseProof(
        await sign(alg, pair.privateKey, { ...header, alg: "RS256" }, { jti: "c" }),
        "dpop+jwt",
      )!;
      expect(await verifyProof(relabeled, key)).toBe(false);
    }
  });

  it("names why a proof was refused, telling a runtime failure from a bad proof", async () => {
    const { pair, jwk } = await generateTestKey("ES256");
    const other = await generateTestKey("ES256");
    const header = {
      typ: "dpop+jwt",
      alg: "ES256",
      jwk,
    };
    const key = publicKey("ES256", jwk, DPOP_ALGORITHMS)!;
    const proof = parseProof(
      await sign("ES256", pair.privateKey, header, { jti: "c" }),
      "dpop+jwt",
    )!;
    expect(await checkProof(proof, key)).toEqual({ ok: true });

    const foreign = parseProof(
      await sign("ES256", other.pair.privateKey, header, { jti: "c" }),
      "dpop+jwt",
    )!;
    expect(await checkProof(foreign, key)).toMatchObject({ ok: false, reason: "signature" });
    expect(await checkProof({ ...proof, signature: proof.signature.slice(1) }, key)).toMatchObject({
      ok: false,
      reason: "signature-length",
    });
    expect(
      await checkProof({ ...proof, header: { ...proof.header, alg: "ES384" } }, key),
    ).toMatchObject({ ok: false, reason: "algorithm-mismatch" });

    // A point off the curve cannot be imported: the server could not check the proof at all.
    const offCurve = {
      alg: "ES256" as const,
      jwk: { ...key.jwk, x: base64Url(new Uint8Array(32)), y: base64Url(new Uint8Array(32)) },
    };
    expect(await checkProof(proof, offCurve)).toMatchObject({
      ok: false,
      reason: "import-failed",
    });
  });

  it("offers only the algorithms the runtime can verify, in the protocol's order", async () => {
    // Node verifies every algorithm Streamist accepts.
    expect(await availableAlgorithms(DPOP_ALGORITHMS)).toEqual([...DPOP_ALGORITHMS]);
    expect(await availableAlgorithms(DBSC_ALGORITHMS)).toEqual([...DBSC_ALGORITHMS]);
  });

  it("accepts only well-formed proofs and keys allowed by the protocol", async () => {
    const es256 = await generateTestKey("ES256");
    const es384 = await generateTestKey("ES384");
    const mldsa = await generateTestKey("ML-DSA-65");

    expect(parseProof(undefined, "dbsc+jwt")).toBeNull();
    expect(parseProof("a.b", "dbsc+jwt")).toBeNull();
    expect(
      parseProof(`${encode({ typ: "JWT", alg: "ES256" })}.${encode({})}.AA`, "dbsc+jwt"),
    ).toBeNull();

    // Algorithm and curve/parameter mismatches and "none".
    expect(publicKey("none", es256.jwk, DPOP_ALGORITHMS)).toBeNull();
    expect(publicKey("ES384", es256.jwk, DPOP_ALGORITHMS)).toBeNull();
    expect(publicKey("ES256", es384.jwk, DPOP_ALGORITHMS)).toBeNull();
    expect(publicKey("ES256", { ...es256.jwk, crv: "P-384" }, DPOP_ALGORITHMS)).toBeNull();
    expect(
      publicKey("ES384", { ...es384.jwk, x: base64Url(new Uint8Array(32)) }, DPOP_ALGORITHMS),
    ).toBeNull();
    expect(
      publicKey("ML-DSA-65", { kty: "AKP", alg: "ML-DSA-44", pub: mldsa.jwk.pub }, DPOP_ALGORITHMS),
    ).toBeNull();
    expect(
      publicKey(
        "ML-DSA-65",
        { kty: "AKP", alg: "ML-DSA-65", pub: base64Url(new Uint8Array(1951)) },
        DPOP_ALGORITHMS,
      ),
    ).toBeNull();
    expect(
      publicKey(
        "RS256",
        { kty: "RSA", n: base64Url(new Uint8Array(128)), e: "AQAB" },
        DPOP_ALGORITHMS,
      ),
    ).toBeNull();

    // Private key material is rejected across all key types.
    expect(publicKey("ES256", es256.privateJwk, DPOP_ALGORITHMS)).toBeNull();
    expect(publicKey("ES384", es384.privateJwk, DPOP_ALGORITHMS)).toBeNull();
    expect(publicKey("ML-DSA-65", mldsa.privateJwk, DPOP_ALGORITHMS)).toBeNull();
    expect(publicKey("ML-DSA-65", { ...mldsa.jwk, priv: "secret" }, DPOP_ALGORITHMS)).toBeNull();

    // DBSC rejects ML-DSA-* and ES512 both on registration and when loading a stored key.
    expect(publicKey("ML-DSA-65", mldsa.jwk, DBSC_ALGORITHMS)).toBeNull();
    expect(publicKey("ES512", (await generateTestKey("ES512")).jwk, DBSC_ALGORITHMS)).toBeNull();
    const storedMldsa = JSON.stringify(publicKey("ML-DSA-65", mldsa.jwk, DPOP_ALGORITHMS));
    expect(storedPublicKey(storedMldsa, DBSC_ALGORITHMS)).toBeNull();
    expect(storedPublicKey(storedMldsa, DPOP_ALGORITHMS)?.alg).toBe("ML-DSA-65");

    // Existing stored ES256 and new ES384 keys remain readable under DBSC.
    const storedEs256 = JSON.stringify(publicKey("ES256", es256.jwk, DBSC_ALGORITHMS));
    const storedEs384 = JSON.stringify(publicKey("ES384", es384.jwk, DBSC_ALGORITHMS));
    expect(storedPublicKey(storedEs256, DBSC_ALGORITHMS)?.alg).toBe("ES256");
    expect(storedPublicKey(storedEs384, DBSC_ALGORITHMS)?.alg).toBe("ES384");
  });

  it("computes RFC 7638 EC thumbprints and RFC 9964 AKP thumbprints with SHA-256", async () => {
    const ec = publicKey(
      "ES256",
      {
        kty: "EC",
        crv: "P-256",
        x: base64Url(new Uint8Array(32).fill(0x11)),
        y: base64Url(new Uint8Array(32).fill(0x22)),
      },
      DPOP_ALGORITHMS,
    )!;
    const expectedEc = createHash("sha256")
      .update(
        JSON.stringify({
          crv: "P-256",
          kty: "EC",
          x: ec.jwk.x,
          y: ec.jwk.y,
        }),
      )
      .digest("base64url");
    expect(await jwkThumbprint(ec)).toBe(expectedEc);

    const akp = publicKey(
      "ML-DSA-65",
      {
        kty: "AKP",
        alg: "ML-DSA-65",
        pub: base64Url(new Uint8Array(1952).fill(0x33)),
      },
      DPOP_ALGORITHMS,
    )!;
    const expectedAkp = createHash("sha256")
      .update(
        JSON.stringify({
          alg: "ML-DSA-65",
          kty: "AKP",
          pub: akp.jwk.pub,
        }),
      )
      .digest("base64url");
    expect(await jwkThumbprint(akp)).toBe(expectedAkp);
  });
});
