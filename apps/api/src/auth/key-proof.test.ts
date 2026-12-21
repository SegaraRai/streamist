import { describe, expect, it } from "vite-plus/test";

import { base64Url } from "../utils.ts";
import { parseProof, publicKey, verifyProof } from "./key-proof.ts";

const encode = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));

async function es256Key() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "ECDSA",
      namedCurve: "P-256",
    },
    true,
    ["sign", "verify"],
  );
  return {
    pair,
    jwk: await crypto.subtle.exportKey("jwk", pair.publicKey),
  };
}

async function sign(
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
) {
  const input = `${encode(header)}.${encode(payload)}`;
  const signature = await crypto.subtle.sign(
    {
      name: "ECDSA",
      hash: "SHA-256",
    },
    privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${base64Url(new Uint8Array(signature))}`;
}

describe("device key proofs", () => {
  it("verifies a proof signed by the key it carries", async () => {
    const { pair, jwk } = await es256Key();
    const jwt = await sign(
      pair.privateKey,
      {
        typ: "dbsc+jwt",
        alg: "ES256",
        jwk,
      },
      {
        jti: "challenge",
      },
    );
    const proof = parseProof(jwt, "dbsc+jwt");
    const key = proof && publicKey(proof.header.alg, proof.header.jwk);
    expect(proof?.payload.jti).toBe("challenge");
    expect(key).toEqual({
      alg: "ES256",
      jwk: {
        kty: "EC",
        crv: "P-256",
        x: jwk.x,
        y: jwk.y,
      },
    });
    expect(await verifyProof(proof!, key!)).toBe(true);
  });

  it("refuses a proof from another key, a tampered payload, or another algorithm", async () => {
    const { pair, jwk } = await es256Key();
    const other = await es256Key();
    const header = {
      typ: "dbsc+jwt",
      alg: "ES256",
      jwk,
    };
    const key = publicKey("ES256", jwk)!;

    const foreign = parseProof(
      await sign(other.pair.privateKey, header, { jti: "c" }),
      "dbsc+jwt",
    )!;
    expect(await verifyProof(foreign, key)).toBe(false);

    const [h, , s] = (await sign(pair.privateKey, header, { jti: "c" })).split(".");
    const tampered = parseProof(`${h}.${encode({ jti: "other" })}.${s}`, "dbsc+jwt")!;
    expect(await verifyProof(tampered, key)).toBe(false);

    const relabeled = parseProof(
      await sign(pair.privateKey, { ...header, alg: "RS256" }, { jti: "c" }),
      "dbsc+jwt",
    )!;
    expect(await verifyProof(relabeled, key)).toBe(false);
  });

  it("accepts only dbsc+jwt proofs and keys Streamist supports", async () => {
    const { jwk } = await es256Key();
    expect(parseProof(undefined, "dbsc+jwt")).toBeNull();
    expect(parseProof("a.b", "dbsc+jwt")).toBeNull();
    expect(
      parseProof(`${encode({ typ: "JWT", alg: "ES256" })}.${encode({})}.AA`, "dbsc+jwt"),
    ).toBeNull();
    expect(publicKey("ES384", jwk)).toBeNull();
    expect(publicKey("ES256", { ...jwk, crv: "P-384" })).toBeNull();
    expect(publicKey("RS256", { kty: "RSA", n: base64Url(new Uint8Array(128)), e: "AQAB" })).toBe(
      null,
    );
    expect(publicKey("ES256", { ...jwk, d: "secret" })).not.toHaveProperty("jwk.d");
  });
});
