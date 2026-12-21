//! DPoP proofs (RFC 9449) backed by a non-exportable P-256 key kept in the platform's keystore.

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "windows")]
mod windows;

use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use url::Url;

use super::AuthError;

#[cfg(any(target_os = "windows", target_os = "android", test))]
pub(super) struct PublicCoordinates {
    pub(super) x: [u8; 32],
    pub(super) y: [u8; 32],
}

/// The device's DPoP signing key for one app channel (production or debug).
pub(super) struct DeviceKey {
    #[cfg(target_os = "windows")]
    inner: windows::Key,
    #[cfg(target_os = "android")]
    inner: android::Key,
    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    _unsupported: (),
}

impl DeviceKey {
    /// Opens or creates the persistent non-exportable P-256 key for `service`.
    pub(super) fn open(service: &str) -> Result<Self, AuthError> {
        let name = format!("{service}.oauth-dpop");
        #[cfg(target_os = "windows")]
        {
            Ok(Self {
                inner: windows::Key::open(&name)?,
            })
        }
        #[cfg(target_os = "android")]
        {
            Ok(Self {
                inner: android::Key::open(&name)?,
            })
        }
        #[cfg(not(any(target_os = "windows", target_os = "android")))]
        {
            let _ = name;
            Err(AuthError::Unsupported)
        }
    }

    /// Creates a fresh DPoP proof JWT for an HTTP request to `url`.
    pub(super) fn prove(&self, method: &str, url: &Url) -> Result<String, AuthError> {
        #[cfg(any(target_os = "windows", target_os = "android"))]
        {
            let jti = oauth2::CsrfToken::new_random().secret().clone();
            let iat = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|error| AuthError::Credential(error.to_string()))?
                .as_secs();
            build_proof(
                self.inner.public(),
                method,
                url,
                &jti,
                iat,
                |signing_input| self.inner.sign(signing_input),
            )
        }
        #[cfg(not(any(target_os = "windows", target_os = "android")))]
        {
            let _ = (method, url);
            Err(AuthError::Unsupported)
        }
    }
}

#[cfg(any(target_os = "windows", target_os = "android", test))]
#[derive(Serialize)]
struct EcJwk {
    kty: &'static str,
    crv: &'static str,
    x: String,
    y: String,
}

#[cfg(any(target_os = "windows", target_os = "android", test))]
#[derive(Serialize)]
struct DpopHeader {
    typ: &'static str,
    alg: &'static str,
    jwk: EcJwk,
}

#[cfg(any(target_os = "windows", target_os = "android", test))]
#[derive(Serialize)]
struct DpopPayload<'a> {
    jti: &'a str,
    htm: &'a str,
    htu: String,
    iat: u64,
}

#[cfg(any(target_os = "windows", target_os = "android", test))]
fn build_proof(
    public: &PublicCoordinates,
    method: &str,
    url: &Url,
    jti: &str,
    iat: u64,
    sign: impl FnOnce(&[u8]) -> Result<[u8; 64], AuthError>,
) -> Result<String, AuthError> {
    let header = DpopHeader {
        typ: "dpop+jwt",
        alg: "ES256",
        jwk: EcJwk {
            kty: "EC",
            crv: "P-256",
            x: base64url(&public.x),
            y: base64url(&public.y),
        },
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
    Ok(format!("{signing_input}.{}", base64url(&signature)))
}

#[cfg(any(target_os = "windows", target_os = "android", test))]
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

/// Converts an ASN.1 DER ECDSA signature (`SEQUENCE { INTEGER r, INTEGER s }`) into the fixed
/// 64-byte IEEE P1363 `r || s` representation required by JWS `ES256`.
#[cfg(any(target_os = "android", test))]
pub(super) fn der_ecdsa_to_p1363(der: &[u8]) -> Result<[u8; 64], AuthError> {
    let invalid = || AuthError::Credential("invalid ECDSA DER signature".into());
    let (tag, body, rest) = read_der_tlv(der).ok_or_else(invalid)?;
    if tag != 0x30 || !rest.is_empty() {
        return Err(invalid());
    }
    let (r_tag, r_bytes, after_r) = read_der_tlv(body).ok_or_else(invalid)?;
    let (s_tag, s_bytes, after_s) = read_der_tlv(after_r).ok_or_else(invalid)?;
    if r_tag != 0x02 || s_tag != 0x02 || !after_s.is_empty() {
        return Err(invalid());
    }
    let mut out = [0_u8; 64];
    copy_der_uint32(r_bytes, &mut out[..32]).ok_or_else(invalid)?;
    copy_der_uint32(s_bytes, &mut out[32..]).ok_or_else(invalid)?;
    Ok(out)
}

#[cfg(any(target_os = "android", test))]
fn read_der_tlv(input: &[u8]) -> Option<(u8, &[u8], &[u8])> {
    let (&tag, rest) = input.split_first()?;
    let (&first_len, rest) = rest.split_first()?;
    let (len, rest) = if first_len & 0x80 == 0 {
        (usize::from(first_len), rest)
    } else {
        let count = usize::from(first_len & 0x7f);
        if count == 0 || count > 2 || rest.len() < count {
            return None;
        }
        let (len_bytes, rest) = rest.split_at(count);
        let mut len = 0_usize;
        for &byte in len_bytes {
            len = (len << 8) | usize::from(byte);
        }
        (len, rest)
    };
    if rest.len() < len {
        return None;
    }
    let (value, tail) = rest.split_at(len);
    Some((tag, value, tail))
}

#[cfg(any(target_os = "android", test))]
fn copy_der_uint32(bytes: &[u8], dest: &mut [u8]) -> Option<()> {
    if bytes.is_empty() {
        return None;
    }
    let trimmed = if bytes.len() > 1 && bytes[0] == 0x00 {
        &bytes[1..]
    } else {
        bytes
    };
    if trimmed.len() > 32 {
        return None;
    }
    let offset = 32 - trimmed.len();
    dest[offset..].copy_from_slice(trimmed);
    Some(())
}

/// Extracts uncompressed P-256 `(x, y)` coordinates from a DER X.509 SubjectPublicKeyInfo.
#[cfg(any(target_os = "android", test))]
pub(super) fn spki_p256_coordinates(spki: &[u8]) -> Result<PublicCoordinates, AuthError> {
    let invalid = || AuthError::Credential("invalid P-256 public key encoding".into());
    let (seq_tag, seq_body, seq_rest) = read_der_tlv(spki).ok_or_else(invalid)?;
    if seq_tag != 0x30 || !seq_rest.is_empty() {
        return Err(invalid());
    }
    let (alg_tag, _alg_body, after_alg) = read_der_tlv(seq_body).ok_or_else(invalid)?;
    let (bit_tag, bit_body, after_bit) = read_der_tlv(after_alg).ok_or_else(invalid)?;
    if alg_tag != 0x30 || bit_tag != 0x03 || !after_bit.is_empty() {
        return Err(invalid());
    }
    // BIT STRING starts with 0 unused bits, followed by 0x04 || x(32) || y(32).
    if bit_body.len() != 66 || bit_body[0] != 0x00 || bit_body[1] != 0x04 {
        return Err(invalid());
    }
    let mut x = [0_u8; 32];
    let mut y = [0_u8; 32];
    x.copy_from_slice(&bit_body[2..34]);
    y.copy_from_slice(&bit_body[34..66]);
    Ok(PublicCoordinates { x, y })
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
    fn builds_compact_dpop_jwt_without_query_or_fragment() {
        let public = PublicCoordinates {
            x: [0x11; 32],
            y: [0x22; 32],
        };
        let url = Url::parse("https://music.example/oauth/token?ignored=1#frag").unwrap();
        let jwt = build_proof(&public, "POST", &url, "nonce-1", 1_700_000_000, |input| {
            assert!(input.contains(&b'.'));
            Ok([0x33; 64])
        })
        .unwrap();

        let parts: Vec<&str> = jwt.split('.').collect();
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[2], base64url(&[0x33; 64]));
        assert!(!jwt.contains('='));
        assert!(parts[0].len() > 20);
        assert!(parts[1].len() > 20);
    }

    #[test]
    fn converts_der_ecdsa_signature_with_leading_zero_and_short_scalar() {
        let mut der = vec![0x30, 0x43];
        // r: 33 bytes with leading 0x00 sign byte
        der.extend_from_slice(&[0x02, 0x21, 0x00]);
        der.extend_from_slice(&[0xaa; 32]);
        // s: 30 bytes (left-padded with two zeros)
        der.extend_from_slice(&[0x02, 0x1e]);
        der.extend_from_slice(&[0xbb; 30]);

        let raw = der_ecdsa_to_p1363(&der).unwrap();
        assert_eq!(&raw[..32], &[0xaa; 32]);
        assert_eq!(&raw[32..34], &[0x00, 0x00]);
        assert_eq!(&raw[34..], &[0xbb; 30]);
    }

    #[test]
    fn extracts_p256_coordinates_from_spki() {
        // Standard P-256 SPKI prefix (26 bytes) + 0x04 + x(32) + y(32) = 91 bytes.
        let mut spki = vec![
            0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06,
            0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04,
        ];
        spki.extend_from_slice(&[0x44; 32]);
        spki.extend_from_slice(&[0x55; 32]);

        let coords = spki_p256_coordinates(&spki).unwrap();
        assert_eq!(coords.x, [0x44; 32]);
        assert_eq!(coords.y, [0x55; 32]);
    }
}
