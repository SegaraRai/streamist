//! Building the compact JWS a DPoP proof is.

use serde::Serialize;
use url::Url;

use crate::auth::AuthError;

use super::algorithm::DpopAlgorithm;

/// Public key material exported from the platform keystore for the DPoP JWK header.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum PublicKeyMaterial {
    Akp {
        alg: DpopAlgorithm,
        bytes: Vec<u8>,
    },
    Ec {
        alg: DpopAlgorithm,
        x: Vec<u8>,
        y: Vec<u8>,
    },
}

impl PublicKeyMaterial {
    pub(super) fn algorithm(&self) -> DpopAlgorithm {
        match self {
            Self::Akp { alg, .. } | Self::Ec { alg, .. } => *alg,
        }
    }
}

#[derive(Serialize)]
#[serde(untagged)]
enum PublicJwk {
    Akp {
        alg: &'static str,
        kty: &'static str,
        #[serde(rename = "pub")]
        pub_key: String,
    },
    Ec {
        kty: &'static str,
        crv: &'static str,
        x: String,
        y: String,
    },
}

#[derive(Serialize)]
struct DpopHeader {
    typ: &'static str,
    alg: &'static str,
    jwk: PublicJwk,
}

#[derive(Serialize)]
struct DpopPayload<'a> {
    jti: &'a str,
    htm: &'a str,
    htu: String,
    iat: u64,
}

pub(super) fn build_proof(
    public: &PublicKeyMaterial,
    method: &str,
    url: &Url,
    jti: &str,
    iat: u64,
    sign: impl FnOnce(&[u8]) -> Result<Vec<u8>, AuthError>,
) -> Result<String, AuthError> {
    let alg = public.algorithm();
    let jwk = match public {
        PublicKeyMaterial::Akp { alg, bytes } => PublicJwk::Akp {
            alg: alg.as_jwa(),
            kty: "AKP",
            pub_key: base64url(bytes),
        },
        PublicKeyMaterial::Ec { alg, x, y } => PublicJwk::Ec {
            kty: "EC",
            crv: alg.ec_curve().expect("EC algorithm has curve"),
            x: base64url(x),
            y: base64url(y),
        },
    };
    let header = DpopHeader {
        typ: "dpop+jwt",
        alg: alg.as_jwa(),
        jwk,
    };
    let payload = DpopPayload {
        jti,
        htm: method,
        htu: format!("{}{}", url.origin().ascii_serialization(), url.path()),
        iat,
    };
    let header_json =
        serde_json::to_vec(&header).map_err(|error| AuthError::Credential(error.to_string()))?;
    let payload_json =
        serde_json::to_vec(&payload).map_err(|error| AuthError::Credential(error.to_string()))?;
    let signing_input = format!("{}.{}", base64url(&header_json), base64url(&payload_json));
    let signature = sign(signing_input.as_bytes())?;
    if signature.len() != alg.signature_len() {
        return Err(AuthError::Credential(format!(
            "unexpected {} signature length: {}",
            alg.as_jwa(),
            signature.len()
        )));
    }
    Ok(format!("{signing_input}.{}", base64url(&signature)))
}

fn base64url(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 {
            u32::from(chunk[1])
        } else {
            0
        };
        let b2 = if chunk.len() > 2 {
            u32::from(chunk[2])
        } else {
            0
        };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_base64url_without_padding() {
        assert_eq!(base64url(b""), "");
        assert_eq!(base64url(b"f"), "Zg");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b"foo"), "Zm9v");
        assert_eq!(base64url(&[0xfb, 0xff, 0xfe]), "-__-");
    }

    #[test]
    fn builds_compact_dpop_jwt_for_all_algorithms() {
        let url = Url::parse("https://music.example/oauth/token?ignored=1#frag").unwrap();
        for (public, sig_len) in [
            (
                PublicKeyMaterial::Akp {
                    alg: DpopAlgorithm::MlDsa87,
                    bytes: vec![0x10; 2_592],
                },
                4_627,
            ),
            (
                PublicKeyMaterial::Akp {
                    alg: DpopAlgorithm::MlDsa65,
                    bytes: vec![0x11; 1_952],
                },
                3_309,
            ),
            (
                PublicKeyMaterial::Akp {
                    alg: DpopAlgorithm::MlDsa44,
                    bytes: vec![0x12; 1_312],
                },
                2_420,
            ),
            (
                PublicKeyMaterial::Ec {
                    alg: DpopAlgorithm::Es512,
                    x: vec![0x21; 66],
                    y: vec![0x31; 66],
                },
                132,
            ),
            (
                PublicKeyMaterial::Ec {
                    alg: DpopAlgorithm::Es384,
                    x: vec![0x22; 48],
                    y: vec![0x33; 48],
                },
                96,
            ),
            (
                PublicKeyMaterial::Ec {
                    alg: DpopAlgorithm::Es256,
                    x: vec![0x44; 32],
                    y: vec![0x55; 32],
                },
                64,
            ),
        ] {
            let jwt = build_proof(&public, "POST", &url, "nonce-1", 1_700_000_000, |input| {
                assert!(input.contains(&b'.'));
                Ok(vec![0x66; sig_len])
            })
            .unwrap();
            let parts: Vec<&str> = jwt.split('.').collect();
            assert_eq!(parts.len(), 3);
            assert_eq!(parts[2], base64url(&vec![0x66; sig_len]));
            assert!(!jwt.contains('='));
        }
    }
}
