//! Windows CNG (`NCrypt`) non-exportable keys (`ML-DSA-65`, `ES384`, `ES256`), verifying
//! hardware backing via `NCRYPT_IMPL_HARDWARE_FLAG` before accepting the hardware tier.

use std::sync::Mutex;

use sha2::{Digest, Sha256, Sha384, Sha512};
use windows::Win32::Foundation::NTE_BAD_KEYSET;
use windows::Win32::Security::{
    Cryptography::{
        BCRYPT_ECCKEY_BLOB, BCRYPT_ECCPUBLIC_BLOB, BCRYPT_ECDSA_P256_ALGORITHM,
        BCRYPT_ECDSA_P384_ALGORITHM, BCRYPT_ECDSA_P521_ALGORITHM, BCRYPT_ECDSA_PUBLIC_P256_MAGIC,
        BCRYPT_ECDSA_PUBLIC_P384_MAGIC, BCRYPT_ECDSA_PUBLIC_P521_MAGIC, CERT_KEY_SPEC,
        MS_KEY_STORAGE_PROVIDER, MS_PLATFORM_CRYPTO_PROVIDER, NCRYPT_FLAGS, NCRYPT_HANDLE,
        NCRYPT_IMPL_HARDWARE_FLAG, NCRYPT_IMPL_TYPE_PROPERTY, NCRYPT_KEY_HANDLE,
        NCRYPT_PROV_HANDLE, NCRYPT_SILENT_FLAG, NCryptCreatePersistedKey, NCryptDeleteKey,
        NCryptExportKey, NCryptFinalizeKey, NCryptFreeObject, NCryptGetProperty, NCryptOpenKey,
        NCryptOpenStorageProvider, NCryptSetProperty, NCryptSignHash,
    },
    OBJECT_SECURITY_INFORMATION,
};
use windows_core::{HSTRING, PCWSTR, w};

use crate::auth::AuthError;

use super::{
    algorithm::{DpopAlgorithm, ProtectionTier},
    proof::PublicKeyMaterial,
};

// Windows 11 24H2+ CNG PQC constants from Windows SDK 10.0.26100 `bcrypt.h` / `ncrypt.h`.
const BCRYPT_MLDSA_ALGORITHM: PCWSTR = w!("ML-DSA");
const NCRYPT_PARAMETER_SET_NAME_PROPERTY: PCWSTR = w!("ParameterSetName");
const BCRYPT_PQDSA_PUBLIC_BLOB: PCWSTR = w!("PQDSAPUBLICBLOB");
const BCRYPT_MLDSA_PUBLIC_MAGIC: u32 = 0x4B50_5344; // "DSPK"

fn ml_dsa_param_set_bytes(algorithm: DpopAlgorithm) -> Option<Vec<u8>> {
    let units: [u16; 3] = match algorithm {
        DpopAlgorithm::MlDsa87 => [b'8' as u16, b'7' as u16, 0],
        DpopAlgorithm::MlDsa65 => [b'6' as u16, b'5' as u16, 0],
        DpopAlgorithm::MlDsa44 => [b'4' as u16, b'4' as u16, 0],
        DpopAlgorithm::Es512 | DpopAlgorithm::Es384 | DpopAlgorithm::Es256 => return None,
    };
    Some(units.iter().flat_map(|unit| unit.to_ne_bytes()).collect())
}

struct ProviderHandle(NCRYPT_PROV_HANDLE);

// SAFETY: `ProviderHandle` is only dropped when `Key` drops and never mutated concurrently.
unsafe impl Send for ProviderHandle {}

impl Drop for ProviderHandle {
    fn drop(&mut self) {
        // SAFETY: `self.0` is an owned provider handle opened by `NCryptOpenStorageProvider`.
        let _ = unsafe { NCryptFreeObject(NCRYPT_HANDLE(self.0.0)) };
    }
}

struct KeyHandle(NCRYPT_KEY_HANDLE);

// SAFETY: Access to the underlying `NCRYPT_KEY_HANDLE` is serialized by `Mutex<KeyHandle>`.
unsafe impl Send for KeyHandle {}

impl Drop for KeyHandle {
    fn drop(&mut self) {
        // SAFETY: `self.0` is an owned key handle opened or created by CNG.
        let _ = unsafe { NCryptFreeObject(NCRYPT_HANDLE(self.0.0)) };
    }
}

impl KeyHandle {
    fn delete(self) {
        let raw = self.0;
        std::mem::forget(self);
        // SAFETY: `raw` is an owned key handle; `NCryptDeleteKey` frees it on success.
        if unsafe { NCryptDeleteKey(raw, 0) }.is_err() {
            let _ = unsafe { NCryptFreeObject(NCRYPT_HANDLE(raw.0)) };
        }
    }
}

pub(super) struct Key {
    // Keep the provider handle alive alongside the key handle.
    _provider: Mutex<ProviderHandle>,
    handle: Mutex<KeyHandle>,
    public: PublicKeyMaterial,
}

fn open_provider(name: PCWSTR) -> windows_core::Result<ProviderHandle> {
    let mut handle = NCRYPT_PROV_HANDLE::default();
    // SAFETY: `handle` is a valid out-pointer and `name` is a static wide string.
    unsafe { NCryptOpenStorageProvider(&mut handle, name, 0)? };
    Ok(ProviderHandle(handle))
}

fn is_hardware_backed(handle: NCRYPT_HANDLE) -> bool {
    let mut value = [0_u8; 4];
    let mut len = 0_u32;
    // SAFETY: Querying the 4-byte `NCRYPT_IMPL_TYPE_PROPERTY` bitmask on a live CNG handle.
    let ok = unsafe {
        NCryptGetProperty(
            handle,
            NCRYPT_IMPL_TYPE_PROPERTY,
            Some(&mut value),
            &mut len,
            OBJECT_SECURITY_INFORMATION(0),
        )
    }
    .is_ok();
    ok && len == 4 && (u32::from_ne_bytes(value) & NCRYPT_IMPL_HARDWARE_FLAG) != 0
}

fn open_existing_in(
    provider: &ProviderHandle,
    key_name: &HSTRING,
) -> windows_core::Result<KeyHandle> {
    let mut key = NCRYPT_KEY_HANDLE::default();
    // SAFETY: `provider.0` is a live CNG provider handle and `key_name` is a valid wide string.
    unsafe {
        NCryptOpenKey(
            provider.0,
            &mut key,
            key_name,
            CERT_KEY_SPEC(0),
            NCRYPT_SILENT_FLAG,
        )?;
    }
    Ok(KeyHandle(key))
}

fn create_persisted(
    provider: &ProviderHandle,
    key_name: &HSTRING,
    algorithm: DpopAlgorithm,
) -> windows_core::Result<KeyHandle> {
    let alg_id = match algorithm {
        DpopAlgorithm::MlDsa87 | DpopAlgorithm::MlDsa65 | DpopAlgorithm::MlDsa44 => {
            BCRYPT_MLDSA_ALGORITHM
        }
        DpopAlgorithm::Es512 => BCRYPT_ECDSA_P521_ALGORITHM,
        DpopAlgorithm::Es384 => BCRYPT_ECDSA_P384_ALGORITHM,
        DpopAlgorithm::Es256 => BCRYPT_ECDSA_P256_ALGORITHM,
    };
    let mut key = NCRYPT_KEY_HANDLE::default();
    // SAFETY: `provider.0` is a live CNG provider handle; omitting `NCRYPT_EXPORT_POLICY_PROPERTY`
    // leaves the key non-exportable.
    unsafe {
        NCryptCreatePersistedKey(
            provider.0,
            &mut key,
            alg_id,
            key_name,
            CERT_KEY_SPEC(0),
            NCRYPT_FLAGS(0),
        )?;
    }
    let handle = KeyHandle(key);
    if let Some(param_bytes) = ml_dsa_param_set_bytes(algorithm) {
        // SAFETY: Setting the ML-DSA parameter set before finalizing the key.
        unsafe {
            NCryptSetProperty(
                NCRYPT_HANDLE(handle.0.0),
                NCRYPT_PARAMETER_SET_NAME_PROPERTY,
                &param_bytes,
                NCRYPT_SILENT_FLAG,
            )?;
        }
    }
    // SAFETY: `handle.0` was just created and has not been finalized yet.
    unsafe { NCryptFinalizeKey(handle.0, NCRYPT_SILENT_FLAG)? };
    Ok(handle)
}

fn export_ecc_public(
    key: &KeyHandle,
    expected_magic: u32,
    coord_len: usize,
) -> Result<Vec<u8>, AuthError> {
    let mut length = 0_u32;
    // SAFETY: Querying required buffer length for the public ECC blob.
    unsafe {
        NCryptExportKey(
            key.0,
            None,
            BCRYPT_ECCPUBLIC_BLOB,
            None,
            None,
            &mut length,
            NCRYPT_SILENT_FLAG,
        )
        .map_err(|error| AuthError::Credential(error.to_string()))?;
    }
    let header_size = std::mem::size_of::<BCRYPT_ECCKEY_BLOB>();
    let expected = header_size + coord_len * 2;
    if (length as usize) != expected {
        return Err(AuthError::Credential(format!(
            "unexpected CNG ECC public blob size: {length}"
        )));
    }
    let mut blob = vec![0_u8; expected];
    // SAFETY: `blob` has the exact length reported by CNG.
    unsafe {
        NCryptExportKey(
            key.0,
            None,
            BCRYPT_ECCPUBLIC_BLOB,
            None,
            Some(&mut blob),
            &mut length,
            NCRYPT_SILENT_FLAG,
        )
        .map_err(|error| AuthError::Credential(error.to_string()))?;
    }
    let magic = u32::from_ne_bytes(blob[0..4].try_into().expect("4 bytes"));
    let cb_key = u32::from_ne_bytes(blob[4..8].try_into().expect("4 bytes"));
    if magic != expected_magic || (cb_key as usize) != coord_len {
        return Err(AuthError::Credential(
            "unexpected CNG ECC key header".into(),
        ));
    }
    Ok(blob[header_size..].to_vec())
}

fn export_mldsa_public(key: &KeyHandle, algorithm: DpopAlgorithm) -> Result<Vec<u8>, AuthError> {
    let expected_len = algorithm
        .ml_dsa_public_key_len()
        .ok_or_else(|| AuthError::Credential("expected ML-DSA algorithm".into()))?;
    let expected_param = ml_dsa_param_set_bytes(algorithm)
        .ok_or_else(|| AuthError::Credential("expected ML-DSA algorithm".into()))?;
    let mut length = 0_u32;
    // SAFETY: Querying required buffer length for `BCRYPT_PQDSA_PUBLIC_BLOB`.
    unsafe {
        NCryptExportKey(
            key.0,
            None,
            BCRYPT_PQDSA_PUBLIC_BLOB,
            None,
            None,
            &mut length,
            NCRYPT_SILENT_FLAG,
        )
        .map_err(|error| AuthError::Credential(error.to_string()))?;
    }
    let mut blob = vec![0_u8; length as usize];
    // SAFETY: `blob` has the exact length reported by CNG.
    unsafe {
        NCryptExportKey(
            key.0,
            None,
            BCRYPT_PQDSA_PUBLIC_BLOB,
            None,
            Some(&mut blob),
            &mut length,
            NCRYPT_SILENT_FLAG,
        )
        .map_err(|error| AuthError::Credential(error.to_string()))?;
    }
    if blob.len() < 12 {
        return Err(AuthError::Credential("truncated CNG PQDSA blob".into()));
    }
    let magic = u32::from_ne_bytes(blob[0..4].try_into().expect("4 bytes"));
    let cb_param = u32::from_ne_bytes(blob[4..8].try_into().expect("4 bytes")) as usize;
    let cb_key = u32::from_ne_bytes(blob[8..12].try_into().expect("4 bytes")) as usize;
    if magic != BCRYPT_MLDSA_PUBLIC_MAGIC
        || cb_key != expected_len
        || blob.len() != 12 + cb_param + cb_key
        || &blob[12..12 + cb_param] != expected_param.as_slice()
    {
        return Err(AuthError::Credential(format!(
            "unexpected CNG {} public key blob",
            algorithm.as_jwa()
        )));
    }
    Ok(blob[12 + cb_param..].to_vec())
}

fn export_public(
    key: &KeyHandle,
    algorithm: DpopAlgorithm,
) -> Result<PublicKeyMaterial, AuthError> {
    if algorithm.ml_dsa_public_key_len().is_some() {
        return Ok(PublicKeyMaterial::Akp {
            alg: algorithm,
            bytes: export_mldsa_public(key, algorithm)?,
        });
    }
    let (magic, coord_len) = match algorithm {
        DpopAlgorithm::Es512 => (BCRYPT_ECDSA_PUBLIC_P521_MAGIC, 66),
        DpopAlgorithm::Es384 => (BCRYPT_ECDSA_PUBLIC_P384_MAGIC, 48),
        DpopAlgorithm::Es256 => (BCRYPT_ECDSA_PUBLIC_P256_MAGIC, 32),
        DpopAlgorithm::MlDsa87 | DpopAlgorithm::MlDsa65 | DpopAlgorithm::MlDsa44 => unreachable!(),
    };
    let coords = export_ecc_public(key, magic, coord_len)?;
    Ok(PublicKeyMaterial::Ec {
        alg: algorithm,
        x: coords[..coord_len].to_vec(),
        y: coords[coord_len..coord_len * 2].to_vec(),
    })
}

pub(super) fn delete_key(name: &str) {
    let key_name = HSTRING::from(name);
    for provider_name in [MS_PLATFORM_CRYPTO_PROVIDER, MS_KEY_STORAGE_PROVIDER] {
        if let Ok(provider) = open_provider(provider_name)
            && let Ok(handle) = open_existing_in(&provider, &key_name)
        {
            handle.delete();
        }
    }
}

impl Key {
    /// Opens a persisted key, returning `None` if neither provider contains it. Transient errors
    /// when a key may still exist are returned as `Err` so temporary failures do not trigger sign-out.
    pub(super) fn open_existing(
        name: &str,
        algorithm: DpopAlgorithm,
    ) -> Result<Option<Self>, AuthError> {
        let key_name = HSTRING::from(name);
        // A TPM key becomes inaccessible if the TPM is cleared or disabled; the software provider
        // is always available, so its response determines whether the key is absent.
        let mut gone = true;
        let mut software_answered = false;
        let mut last_error = None;
        for (provider_name, software) in [
            (MS_PLATFORM_CRYPTO_PROVIDER, false),
            (MS_KEY_STORAGE_PROVIDER, true),
        ] {
            let provider = match open_provider(provider_name) {
                Ok(provider) => provider,
                Err(error) => {
                    last_error = Some(error.to_string());
                    continue;
                }
            };
            software_answered |= software;
            match open_existing_in(&provider, &key_name) {
                Ok(handle) => {
                    let public = export_public(&handle, algorithm)?;
                    return Ok(Some(Self {
                        _provider: Mutex::new(provider),
                        handle: Mutex::new(handle),
                        public,
                    }));
                }
                Err(error) if error.code() == NTE_BAD_KEYSET => {}
                Err(error) => {
                    gone = false;
                    last_error = Some(error.to_string());
                }
            }
        }
        if gone && software_answered {
            return Ok(None);
        }
        Err(AuthError::Credential(format!(
            "the DPoP key could not be opened from Windows CNG: {}",
            last_error.unwrap_or_default()
        )))
    }

    pub(super) fn create_best(
        name: &str,
        candidates: &[(ProtectionTier, DpopAlgorithm)],
    ) -> Result<(DpopAlgorithm, Self), AuthError> {
        let key_name = HSTRING::from(name);
        let mut last_error = None;
        for &(tier, algorithm) in candidates {
            let provider_name = match tier {
                ProtectionTier::Hardware => MS_PLATFORM_CRYPTO_PROVIDER,
                ProtectionTier::Software => MS_KEY_STORAGE_PROVIDER,
            };
            let provider = match open_provider(provider_name) {
                Ok(provider) => provider,
                Err(error) => {
                    last_error = Some(error.to_string());
                    continue;
                }
            };
            if tier == ProtectionTier::Hardware && !is_hardware_backed(NCRYPT_HANDLE(provider.0.0))
            {
                last_error = Some("CNG provider is not hardware-backed".into());
                continue;
            }
            let handle = match create_persisted(&provider, &key_name, algorithm) {
                Ok(handle) => handle,
                Err(error) => {
                    last_error = Some(error.to_string());
                    continue;
                }
            };
            if tier == ProtectionTier::Hardware && !is_hardware_backed(NCRYPT_HANDLE(handle.0.0)) {
                handle.delete();
                last_error = Some("CNG key is not hardware-backed".into());
                continue;
            }
            let public = match export_public(&handle, algorithm) {
                Ok(public) => public,
                Err(error) => {
                    handle.delete();
                    last_error = Some(error.to_string());
                    continue;
                }
            };
            return Ok((
                algorithm,
                Self {
                    _provider: Mutex::new(provider),
                    handle: Mutex::new(handle),
                    public,
                },
            ));
        }
        Err(AuthError::Credential(
            last_error.unwrap_or_else(|| "CNG key creation failed".into()),
        ))
    }

    pub(super) fn public(&self) -> &PublicKeyMaterial {
        &self.public
    }

    pub(super) fn sign(&self, message: &[u8]) -> Result<Vec<u8>, AuthError> {
        let alg = self.public.algorithm();
        let input: Vec<u8> = match alg {
            // RFC 9964 pure ML-DSA signs the JWS signing input directly with no pre-hash.
            DpopAlgorithm::MlDsa87 | DpopAlgorithm::MlDsa65 | DpopAlgorithm::MlDsa44 => {
                message.to_vec()
            }
            DpopAlgorithm::Es512 => Sha512::digest(message).to_vec(),
            DpopAlgorithm::Es384 => Sha384::digest(message).to_vec(),
            DpopAlgorithm::Es256 => Sha256::digest(message).to_vec(),
        };
        let expected_len = alg.signature_len();
        let handle = self
            .handle
            .lock()
            .map_err(|error| AuthError::Credential(error.to_string()))?;
        let mut signature = vec![0_u8; expected_len];
        let mut length = 0_u32;
        // SAFETY: `handle.0` is locked exclusively, and `NCryptSignHash` writes raw signatures
        // (IEEE P1363 `r || s` for ECDSA, 3309-byte FIPS 204 signature for ML-DSA-65).
        unsafe {
            NCryptSignHash(
                handle.0,
                None,
                &input,
                Some(&mut signature),
                &mut length,
                NCRYPT_SILENT_FLAG,
            )
            .map_err(|error| AuthError::Credential(error.to_string()))?;
        }
        if (length as usize) != expected_len {
            return Err(AuthError::Credential(format!(
                "unexpected CNG {} signature length: {length}",
                alg.as_jwa()
            )));
        }
        Ok(signature)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_reopens_and_signs_ecdsa_keys_with_windows_cng() {
        for alg in [
            DpopAlgorithm::Es512,
            DpopAlgorithm::Es384,
            DpopAlgorithm::Es256,
        ] {
            let name = format!(
                "app.streamist.test.dpop.{}",
                oauth2::CsrfToken::new_random().secret()
            );
            let (chosen, key) = Key::create_best(
                &name,
                &[
                    (ProtectionTier::Hardware, alg),
                    (ProtectionTier::Software, alg),
                ],
            )
            .unwrap();
            assert_eq!(chosen, alg);
            let reopened = Key::open_existing(&name, alg).unwrap().unwrap();
            assert_eq!(key.public(), reopened.public());

            let sig = key.sign(b"dpop-test-message").unwrap();
            assert_eq!(sig.len(), alg.signature_len());
            assert!(sig.iter().any(|&b| b != 0));

            drop(reopened);
            drop(key);
            delete_key(&name);
            // A deleted key returns `Ok(None)`, prompting the user to sign in again.
            assert!(matches!(Key::open_existing(&name, alg), Ok(None)));
        }
    }

    #[test]
    fn creates_reopens_and_signs_mldsa_keys_when_supported_by_host() {
        for alg in [
            DpopAlgorithm::MlDsa87,
            DpopAlgorithm::MlDsa65,
            DpopAlgorithm::MlDsa44,
        ] {
            let name = format!(
                "app.streamist.test.dpop.mldsa.{}",
                oauth2::CsrfToken::new_random().secret()
            );
            let Ok((chosen, key)) = Key::create_best(
                &name,
                &[
                    (ProtectionTier::Hardware, alg),
                    (ProtectionTier::Software, alg),
                ],
            ) else {
                continue;
            };
            assert_eq!(chosen, alg);
            let reopened = Key::open_existing(&name, alg).unwrap().unwrap();
            assert_eq!(key.public(), reopened.public());

            let sig = key.sign(b"dpop-mldsa-test-message").unwrap();
            assert_eq!(sig.len(), alg.signature_len());
            assert!(sig.iter().any(|&b| b != 0));

            drop(reopened);
            drop(key);
            delete_key(&name);
            // A deleted key returns `Ok(None)`, prompting the user to sign in again.
            assert!(matches!(Key::open_existing(&name, alg), Ok(None)));
        }
    }
}
