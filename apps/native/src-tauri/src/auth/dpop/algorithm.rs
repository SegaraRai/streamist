//! The signature algorithms a DPoP key can use, and the order a new key tries them in.

use serde::{Deserialize, Serialize};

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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ProtectionTier {
    Hardware,
    Software,
}

/// Filters server-advertised JWA algorithm names into our supported set in preference order,
/// ignoring the server's array order per RFC 9449 §5.1.
pub(in crate::auth) fn supported_algorithms(advertised: &[String]) -> Vec<DpopAlgorithm> {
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
