//! DPoP proofs (RFC 9449) backed by a non-exportable key kept in the platform's keystore.

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "windows")]
mod windows;

use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use url::Url;

use super::AuthError;

/// Algorithms the native apps can generate and sign with.
///
/// Variant order is not significant; selection order is defined by [`Self::PREFERENCE`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum DpopAlgorithm {
    #[serde(rename = "ML-DSA-87")]
    MlDsa87,
    #[serde(rename = "ML-DSA-65")]
    MlDsa65,
    #[serde(rename = "ML-DSA-44")]
    MlDsa44,
    #[serde(rename = "ES512")]
    Es512,
    #[serde(rename = "ES384")]
    Es384,
    #[serde(rename = "ES256")]
    Es256,
}

impl DpopAlgorithm {
    /// Balanced selection preference order within one protection tier (`ML-DSA-65` before
    /// `ML-DSA-87` / `ML-DSA-44`, and `ES384` before `ES512` / `ES256`).
    pub const PREFERENCE: [Self; 6] = [
        Self::MlDsa65,
        Self::MlDsa87,
        Self::MlDsa44,
        Self::Es384,
        Self::Es512,
        Self::Es256,
    ];

    pub fn as_jwa(self) -> &'static str {
        match self {
            Self::MlDsa87 => "ML-DSA-87",
            Self::MlDsa65 => "ML-DSA-65",
            Self::MlDsa44 => "ML-DSA-44",
            Self::Es512 => "ES512",
            Self::Es384 => "ES384",
            Self::Es256 => "ES256",
        }
    }

    pub fn from_jwa(value: &str) -> Option<Self> {
        match value {
            "ML-DSA-87" => Some(Self::MlDsa87),
            "ML-DSA-65" => Some(Self::MlDsa65),
            "ML-DSA-44" => Some(Self::MlDsa44),
            "ES512" => Some(Self::Es512),
            "ES384" => Some(Self::Es384),
            "ES256" => Some(Self::Es256),
            _ => None,
        }
    }

    #[cfg(any(target_os = "windows", target_os = "android", test))]
    pub(super) fn signature_len(self) -> usize {
        match self {
            Self::MlDsa87 => 4_627,
            Self::MlDsa65 => 3_309,
            Self::MlDsa44 => 2_420,
            Self::Es512 => 132,
            Self::Es384 => 96,
            Self::Es256 => 64,
        }
    }

    #[cfg(any(target_os = "windows", target_os = "android", test))]
    pub(super) fn ml_dsa_public_key_len(self) -> Option<usize> {
        match self {
            Self::MlDsa87 => Some(2_592),
            Self::MlDsa65 => Some(1_952),
            Self::MlDsa44 => Some(1_312),
            Self::Es512 | Self::Es384 | Self::Es256 => None,
        }
    }

    #[cfg(any(target_os = "android", test))]
    pub(super) fn ec_coord_len(self) -> Option<usize> {
        match self {
            Self::Es512 => Some(66),
            Self::Es384 => Some(48),
            Self::Es256 => Some(32),
            Self::MlDsa87 | Self::MlDsa65 | Self::MlDsa44 => None,
        }
    }

    #[cfg(any(target_os = "windows", target_os = "android", test))]
    pub(super) fn ec_curve(self) -> Option<&'static str> {
        match self {
            Self::Es512 => Some("P-521"),
            Self::Es384 => Some("P-384"),
            Self::Es256 => Some("P-256"),
            Self::MlDsa87 | Self::MlDsa65 | Self::MlDsa44 => None,
        }
    }
}

/// Identifies a persisted DPoP key stored in the platform keystore for one account.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DpopKeyRef {
    pub name: String,
    pub algorithm: DpopAlgorithm,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ProtectionTier {
    Hardware,
    Software,
}

/// Public key material exported from the platform keystore for the DPoP JWK header.
#[cfg(any(target_os = "windows", target_os = "android", test))]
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

#[cfg(any(target_os = "windows", target_os = "android", test))]
impl PublicKeyMaterial {
    pub(super) fn algorithm(&self) -> DpopAlgorithm {
        match self {
            Self::Akp { alg, .. } | Self::Ec { alg, .. } => *alg,
        }
    }
}

/// Filters server-advertised JWA algorithm names into our supported set in preference order,
/// ignoring the server's array order per RFC 9449 §5.1.
pub(super) fn supported_algorithms(advertised: &[String]) -> Vec<DpopAlgorithm> {
    DpopAlgorithm::PREFERENCE
        .into_iter()
        .filter(|alg| {
            advertised
                .iter()
                .any(|name| DpopAlgorithm::from_jwa(name) == Some(*alg))
        })
        .collect()
}

/// Ordered `(tier, algorithm)` attempts: every hardware-backed option before any non-exportable
/// software keystore option.
pub(super) fn candidate_order(allowed: &[DpopAlgorithm]) -> Vec<(ProtectionTier, DpopAlgorithm)> {
    let mut order = Vec::with_capacity(allowed.len() * 2);
    for tier in [ProtectionTier::Hardware, ProtectionTier::Software] {
        for alg in DpopAlgorithm::PREFERENCE {
            if allowed.contains(&alg) {
                order.push((tier, alg));
            }
        }
    }
    order
}

/// The DPoP signing key bound to an account (or legacy app-channel key for older sign-ins).
pub(super) struct DeviceKey {
    key_ref: DpopKeyRef,
    #[cfg(target_os = "windows")]
    inner: windows::Key,
    #[cfg(target_os = "android")]
    inner: android::Key,
    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    _unsupported: (),
}

impl DeviceKey {
    /// Opens an existing persisted key by its recorded name and algorithm. Never re-selects or
    /// silently generates a replacement key.
    pub(super) fn open_existing(key_ref: &DpopKeyRef) -> Result<Self, AuthError> {
        #[cfg(target_os = "windows")]
        {
            Ok(Self {
                key_ref: key_ref.clone(),
                inner: windows::Key::open_existing(&key_ref.name, key_ref.algorithm)?,
            })
        }
        #[cfg(target_os = "android")]
        {
            Ok(Self {
                key_ref: key_ref.clone(),
                inner: android::Key::open_existing(&key_ref.name, key_ref.algorithm)?,
            })
        }
        #[cfg(not(any(target_os = "windows", target_os = "android")))]
        {
            let _ = key_ref;
            Err(AuthError::Unsupported)
        }
    }

    /// Opens or creates the legacy shared P-256 key (`{service}.oauth-dpop`) used by sign-ins
    /// saved before per-account DPoP keys were introduced.
    pub(super) fn open_legacy(service: &str) -> Result<Self, AuthError> {
        let name = format!("{service}.oauth-dpop");
        let key_ref = DpopKeyRef {
            name: name.clone(),
            algorithm: DpopAlgorithm::Es256,
        };
        #[cfg(target_os = "windows")]
        {
            Ok(Self {
                key_ref,
                inner: windows::Key::open_or_create_legacy(&name)?,
            })
        }
        #[cfg(target_os = "android")]
        {
            Ok(Self {
                key_ref,
                inner: android::Key::open_or_create_legacy(&name)?,
            })
        }
        #[cfg(not(any(target_os = "windows", target_os = "android")))]
        {
            let _ = key_ref;
            Err(AuthError::Unsupported)
        }
    }

    /// Creates a fresh dedicated key for a new sign-in, choosing the strongest `(tier, algorithm)`
    /// supported by both the server and this device.
    pub(super) fn create_for_server(
        service: &str,
        allowed: &[DpopAlgorithm],
    ) -> Result<Self, AuthError> {
        let candidates = candidate_order(allowed);
        if candidates.is_empty() {
            return Err(AuthError::InvalidResponse(
                "Server does not support any compatible DPoP signing algorithm".into(),
            ));
        }
        let name = format!(
            "{service}.oauth-dpop.{}",
            oauth2::CsrfToken::new_random().secret()
        );
        #[cfg(target_os = "windows")]
        {
            let (algorithm, inner) = windows::Key::create_best(&name, &candidates)?;
            Ok(Self {
                key_ref: DpopKeyRef { name, algorithm },
                inner,
            })
        }
        #[cfg(target_os = "android")]
        {
            let (algorithm, inner) = android::Key::create_best(&name, &candidates)?;
            Ok(Self {
                key_ref: DpopKeyRef { name, algorithm },
                inner,
            })
        }
        #[cfg(not(any(target_os = "windows", target_os = "android")))]
        {
            let _ = name;
            Err(AuthError::Unsupported)
        }
    }

    /// Best-effort deletion of a dedicated key from the platform keystore.
    pub(super) fn delete(key_ref: &DpopKeyRef) {
        #[cfg(target_os = "windows")]
        windows::delete_key(&key_ref.name);
        #[cfg(target_os = "android")]
        android::delete_key(&key_ref.name);
        #[cfg(not(any(target_os = "windows", target_os = "android")))]
        let _ = key_ref;
    }

    pub(super) fn key_ref(&self) -> &DpopKeyRef {
        &self.key_ref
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

#[cfg(any(target_os = "windows", target_os = "android", test))]
#[derive(Serialize)]
struct DpopHeader {
    typ: &'static str,
    alg: &'static str,
    jwk: PublicJwk,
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
/// IEEE P1363 `r || s` representation required by JWS (`coord_len * 2` bytes).
#[cfg(any(target_os = "android", test))]
pub(super) fn der_ecdsa_to_p1363(der: &[u8], coord_len: usize) -> Result<Vec<u8>, AuthError> {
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
    let mut out = vec![0_u8; coord_len * 2];
    copy_der_uint(r_bytes, &mut out[..coord_len]).ok_or_else(invalid)?;
    copy_der_uint(s_bytes, &mut out[coord_len..]).ok_or_else(invalid)?;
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
fn copy_der_uint(bytes: &[u8], dest: &mut [u8]) -> Option<()> {
    if bytes.is_empty() {
        return None;
    }
    let trimmed = if bytes.len() > 1 && bytes[0] == 0x00 {
        &bytes[1..]
    } else {
        bytes
    };
    if trimmed.len() > dest.len() {
        return None;
    }
    let offset = dest.len() - trimmed.len();
    dest[offset..].copy_from_slice(trimmed);
    Some(())
}

/// Extracts public key material from a DER X.509 SubjectPublicKeyInfo for `algorithm`.
#[cfg(any(target_os = "android", test))]
pub(super) fn spki_public_key(
    spki: &[u8],
    algorithm: DpopAlgorithm,
) -> Result<PublicKeyMaterial, AuthError> {
    let invalid = || AuthError::Credential("invalid SubjectPublicKeyInfo encoding".into());
    let (seq_tag, seq_body, seq_rest) = read_der_tlv(spki).ok_or_else(invalid)?;
    if seq_tag != 0x30 || !seq_rest.is_empty() {
        return Err(invalid());
    }
    let (alg_tag, _alg_body, after_alg) = read_der_tlv(seq_body).ok_or_else(invalid)?;
    let (bit_tag, bit_body, after_bit) = read_der_tlv(after_alg).ok_or_else(invalid)?;
    if alg_tag != 0x30 || bit_tag != 0x03 || !after_bit.is_empty() || bit_body.is_empty() {
        return Err(invalid());
    }
    // First byte of BIT STRING is the number of unused bits (must be 0).
    if bit_body[0] != 0x00 {
        return Err(invalid());
    }
    let raw = &bit_body[1..];
    if let Some(expected_len) = algorithm.ml_dsa_public_key_len() {
        if raw.len() != expected_len {
            return Err(invalid());
        }
        return Ok(PublicKeyMaterial::Akp {
            alg: algorithm,
            bytes: raw.to_vec(),
        });
    }
    let coord_len = algorithm.ec_coord_len().ok_or_else(invalid)?;
    if raw.len() != 1 + coord_len * 2 || raw[0] != 0x04 {
        return Err(invalid());
    }
    Ok(PublicKeyMaterial::Ec {
        alg: algorithm,
        x: raw[1..1 + coord_len].to_vec(),
        y: raw[1 + coord_len..1 + coord_len * 2].to_vec(),
    })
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
    fn ignores_server_array_order_and_prefers_hardware_before_software() {
        let server_old = supported_algorithms(&["RS256".into(), "ES256".into()]);
        assert_eq!(server_old, vec![DpopAlgorithm::Es256]);
        assert_eq!(
            candidate_order(&server_old),
            vec![
                (ProtectionTier::Hardware, DpopAlgorithm::Es256),
                (ProtectionTier::Software, DpopAlgorithm::Es256),
            ]
        );

        let server_new = supported_algorithms(&[
            "RS256".into(),
            "ES256".into(),
            "ES384".into(),
            "ES512".into(),
            "ML-DSA-44".into(),
            "ML-DSA-65".into(),
            "ML-DSA-87".into(),
        ]);
        assert_eq!(
            server_new,
            vec![
                DpopAlgorithm::MlDsa65,
                DpopAlgorithm::MlDsa87,
                DpopAlgorithm::MlDsa44,
                DpopAlgorithm::Es384,
                DpopAlgorithm::Es512,
                DpopAlgorithm::Es256,
            ]
        );
        assert_eq!(
            candidate_order(&server_new),
            vec![
                (ProtectionTier::Hardware, DpopAlgorithm::MlDsa65),
                (ProtectionTier::Hardware, DpopAlgorithm::MlDsa87),
                (ProtectionTier::Hardware, DpopAlgorithm::MlDsa44),
                (ProtectionTier::Hardware, DpopAlgorithm::Es384),
                (ProtectionTier::Hardware, DpopAlgorithm::Es512),
                (ProtectionTier::Hardware, DpopAlgorithm::Es256),
                (ProtectionTier::Software, DpopAlgorithm::MlDsa65),
                (ProtectionTier::Software, DpopAlgorithm::MlDsa87),
                (ProtectionTier::Software, DpopAlgorithm::MlDsa44),
                (ProtectionTier::Software, DpopAlgorithm::Es384),
                (ProtectionTier::Software, DpopAlgorithm::Es512),
                (ProtectionTier::Software, DpopAlgorithm::Es256),
            ]
        );

        assert!(supported_algorithms(&["RS256".into(), "none".into()]).is_empty());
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

    #[test]
    fn converts_der_ecdsa_signatures_for_p256_and_p384() {
        let mut der_256 = vec![0x30, 0x43, 0x02, 0x21, 0x00];
        der_256.extend_from_slice(&[0xaa; 32]);
        der_256.extend_from_slice(&[0x02, 0x1e]);
        der_256.extend_from_slice(&[0xbb; 30]);
        let raw_256 = der_ecdsa_to_p1363(&der_256, 32).unwrap();
        assert_eq!(raw_256.len(), 64);
        assert_eq!(&raw_256[..32], &[0xaa; 32]);
        assert_eq!(&raw_256[32..34], &[0x00, 0x00]);
        assert_eq!(&raw_256[34..], &[0xbb; 30]);

        let mut der_384 = vec![0x30, 0x65, 0x02, 0x31, 0x00];
        der_384.extend_from_slice(&[0xcc; 48]);
        der_384.extend_from_slice(&[0x02, 0x30]);
        der_384.extend_from_slice(&[0xdd; 48]);
        let raw_384 = der_ecdsa_to_p1363(&der_384, 48).unwrap();
        assert_eq!(raw_384.len(), 96);
        assert_eq!(&raw_384[..48], &[0xcc; 48]);
        assert_eq!(&raw_384[48..], &[0xdd; 48]);
    }

    #[test]
    fn extracts_public_keys_from_spki_for_p256_p384_and_mldsa65() {
        let mut spki_256 = vec![
            0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06,
            0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04,
        ];
        spki_256.extend_from_slice(&[0x44; 32]);
        spki_256.extend_from_slice(&[0x55; 32]);
        assert_eq!(
            spki_public_key(&spki_256, DpopAlgorithm::Es256).unwrap(),
            PublicKeyMaterial::Ec {
                alg: DpopAlgorithm::Es256,
                x: vec![0x44; 32],
                y: vec![0x55; 32],
            }
        );

        let mut spki_384 = vec![
            0x30, 0x76, 0x30, 0x10, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06,
            0x05, 0x2b, 0x81, 0x04, 0x00, 0x22, 0x03, 0x62, 0x00, 0x04,
        ];
        spki_384.extend_from_slice(&[0x12; 48]);
        spki_384.extend_from_slice(&[0x34; 48]);
        assert_eq!(
            spki_public_key(&spki_384, DpopAlgorithm::Es384).unwrap(),
            PublicKeyMaterial::Ec {
                alg: DpopAlgorithm::Es384,
                x: vec![0x12; 48],
                y: vec![0x34; 48],
            }
        );

        // ML-DSA-65 SPKI: SEQUENCE { AlgorithmIdentifier(13 bytes), BIT STRING(1953 bytes) }.
        let mut spki_mldsa = vec![
            0x30, 0x82, 0x07, 0xb2, // SEQUENCE len = 1970 (13 + 4 + 1953)
            0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x12, 0x03,
            0x82, 0x07, 0xa1, 0x00, // BIT STRING len = 1953, 0 unused bits
        ];
        spki_mldsa.extend_from_slice(&[0x77; 1_952]);
        assert_eq!(
            spki_public_key(&spki_mldsa, DpopAlgorithm::MlDsa65).unwrap(),
            PublicKeyMaterial::Akp {
                alg: DpopAlgorithm::MlDsa65,
                bytes: vec![0x77; 1_952],
            }
        );
    }
}
