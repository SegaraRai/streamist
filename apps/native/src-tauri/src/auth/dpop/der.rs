//! The DER that Android Keystore returns: ECDSA signatures and SubjectPublicKeyInfo.

use crate::auth::AuthError;

use super::{algorithm::DpopAlgorithm, proof::PublicKeyMaterial};

/// Converts an ASN.1 DER ECDSA signature (`SEQUENCE { INTEGER r, INTEGER s }`) into the fixed
/// IEEE P1363 `r || s` representation required by JWS (`coord_len * 2` bytes).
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
