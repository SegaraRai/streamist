//! Windows CNG (`NCrypt`) non-exportable P-256 key, preferring the TPM platform provider.

use std::sync::Mutex;

use sha2::{Digest, Sha256};
use windows::Win32::Security::Cryptography::{
    BCRYPT_ECCKEY_BLOB, BCRYPT_ECCPUBLIC_BLOB, BCRYPT_ECDSA_P256_ALGORITHM,
    BCRYPT_ECDSA_PUBLIC_P256_MAGIC, CERT_KEY_SPEC, MS_KEY_STORAGE_PROVIDER,
    MS_PLATFORM_CRYPTO_PROVIDER, NCRYPT_FLAGS, NCRYPT_HANDLE, NCRYPT_KEY_HANDLE,
    NCRYPT_PROV_HANDLE, NCRYPT_SILENT_FLAG, NCryptCreatePersistedKey, NCryptExportKey,
    NCryptFinalizeKey, NCryptFreeObject, NCryptOpenKey, NCryptOpenStorageProvider, NCryptSignHash,
};
use windows_core::{HSTRING, PCWSTR};

use crate::auth::AuthError;

use super::PublicCoordinates;

/// Serializes first-time key creation across `AuthManager` instances in the same process.
static KEY_INIT: Mutex<()> = Mutex::new(());

struct ProviderHandle(NCRYPT_PROV_HANDLE);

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

pub(super) struct Key {
    // Keep the provider handle alive alongside the key handle.
    _provider: Mutex<ProviderHandle>,
    handle: Mutex<KeyHandle>,
    public: PublicCoordinates,
}

// SAFETY: `ProviderHandle` is only dropped when `Key` drops and never mutated concurrently.
unsafe impl Send for ProviderHandle {}

fn open_provider(name: PCWSTR) -> windows_core::Result<ProviderHandle> {
    let mut handle = NCRYPT_PROV_HANDLE::default();
    // SAFETY: `handle` is a valid out-pointer and `name` is a static wide string.
    unsafe { NCryptOpenStorageProvider(&mut handle, name, 0)? };
    Ok(ProviderHandle(handle))
}

fn open_existing(provider: &ProviderHandle, key_name: &HSTRING) -> windows_core::Result<KeyHandle> {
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
) -> windows_core::Result<KeyHandle> {
    let mut key = NCRYPT_KEY_HANDLE::default();
    // SAFETY: `provider.0` is a live CNG provider handle; omitting `NCRYPT_EXPORT_POLICY_PROPERTY`
    // leaves the key non-exportable.
    unsafe {
        NCryptCreatePersistedKey(
            provider.0,
            &mut key,
            BCRYPT_ECDSA_P256_ALGORITHM,
            key_name,
            CERT_KEY_SPEC(0),
            NCRYPT_FLAGS(0),
        )?;
    }
    let handle = KeyHandle(key);
    // SAFETY: `handle.0` was just created and has not been finalized yet.
    unsafe { NCryptFinalizeKey(handle.0, NCRYPT_SILENT_FLAG)? };
    Ok(handle)
}

fn export_public(key: &KeyHandle) -> Result<PublicCoordinates, AuthError> {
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
    let expected = header_size + 64;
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
    if magic != BCRYPT_ECDSA_PUBLIC_P256_MAGIC || cb_key != 32 {
        return Err(AuthError::Credential(
            "unexpected CNG P-256 key header".into(),
        ));
    }
    let mut x = [0_u8; 32];
    let mut y = [0_u8; 32];
    x.copy_from_slice(&blob[header_size..header_size + 32]);
    y.copy_from_slice(&blob[header_size + 32..header_size + 64]);
    Ok(PublicCoordinates { x, y })
}

impl Key {
    pub(super) fn open(name: &str) -> Result<Self, AuthError> {
        let _guard = KEY_INIT
            .lock()
            .map_err(|error| AuthError::Credential(error.to_string()))?;
        let key_name = HSTRING::from(name);
        let providers = [MS_PLATFORM_CRYPTO_PROVIDER, MS_KEY_STORAGE_PROVIDER];

        // Check existing keys across both providers before creating a new one, so a key created
        // under the software KSP is found instead of shadowed.
        for provider_name in providers {
            if let Ok(provider) = open_provider(provider_name)
                && let Ok(handle) = open_existing(&provider, &key_name)
            {
                let public = export_public(&handle)?;
                return Ok(Self {
                    _provider: Mutex::new(provider),
                    handle: Mutex::new(handle),
                    public,
                });
            }
        }

        let mut last_error = None;
        for provider_name in providers {
            match open_provider(provider_name)
                .and_then(|provider| create_persisted(&provider, &key_name).map(|h| (provider, h)))
            {
                Ok((provider, handle)) => {
                    let public = export_public(&handle)?;
                    return Ok(Self {
                        _provider: Mutex::new(provider),
                        handle: Mutex::new(handle),
                        public,
                    });
                }
                Err(error) => last_error = Some(error),
            }
        }

        Err(AuthError::Credential(last_error.map_or_else(
            || "CNG key creation failed".into(),
            |e| e.to_string(),
        )))
    }

    pub(super) fn public(&self) -> &PublicCoordinates {
        &self.public
    }

    pub(super) fn sign(&self, message: &[u8]) -> Result<[u8; 64], AuthError> {
        let digest = Sha256::digest(message);
        let handle = self
            .handle
            .lock()
            .map_err(|error| AuthError::Credential(error.to_string()))?;
        let mut signature = [0_u8; 64];
        let mut length = 0_u32;
        // SAFETY: `handle.0` is locked exclusively, `digest` is 32 bytes (SHA-256), and
        // `NCryptSignHash` writes raw IEEE P1363 `r || s` (64 bytes) for `ECDSA_P256`.
        unsafe {
            NCryptSignHash(
                handle.0,
                None,
                &digest,
                Some(&mut signature),
                &mut length,
                NCRYPT_SILENT_FLAG,
            )
            .map_err(|error| AuthError::Credential(error.to_string()))?;
        }
        if length != 64 {
            return Err(AuthError::Credential(format!(
                "unexpected CNG ECDSA signature length: {length}"
            )));
        }
        Ok(signature)
    }
}

#[cfg(test)]
mod tests {
    use windows::Win32::Security::Cryptography::NCryptDeleteKey;

    use super::*;

    #[test]
    fn creates_reopens_and_signs_with_windows_cng() {
        let name = format!(
            "app.streamist.test.dpop.{}",
            oauth2::CsrfToken::new_random().secret()
        );
        let key = Key::open(&name).unwrap();
        let reopened = Key::open(&name).unwrap();
        assert_eq!(key.public().x, reopened.public().x);
        assert_eq!(key.public().y, reopened.public().y);

        let sig = key.sign(b"dpop-test-message").unwrap();
        assert_ne!(sig, [0_u8; 64]);

        // Clean up the test key from CNG storage.
        drop(reopened);
        let handle = key.handle.into_inner().unwrap();
        let raw = handle.0;
        std::mem::forget(handle);
        // SAFETY: `raw` is a valid key handle; `NCryptDeleteKey` frees it on success.
        unsafe { NCryptDeleteKey(raw, 0).unwrap() };
    }
}
