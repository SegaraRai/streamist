//! Android Keystore non-exportable keys (`ML-DSA-65`, `ES384`, `ES256`), preferring StrongBox
//! then TEE hardware backing, and verifying hardware protection via `KeyInfo`.

use std::sync::Mutex;

use jni::{
    Env, jni_sig, jni_str,
    objects::{JByteArray, JObject, JValue},
    vm::JavaVM,
};

use crate::auth::AuthError;

use super::{
    DpopAlgorithm, ProtectionTier, PublicKeyMaterial, der_ecdsa_to_p1363, spki_public_key,
};

/// Serializes first-time legacy key creation across `AuthManager` instances in the same process.
static KEY_INIT: Mutex<()> = Mutex::new(());

/// `android.security.keystore.KeyProperties.PURPOSE_SIGN`.
const PURPOSE_SIGN: i32 = 4;

impl From<jni::errors::Error> for AuthError {
    fn from(error: jni::errors::Error) -> Self {
        AuthError::Credential(error.to_string())
    }
}

fn jvm() -> Result<JavaVM, AuthError> {
    let vm_ptr = ndk_context::android_context().vm();
    if vm_ptr.is_null() {
        return Err(AuthError::Credential(
            "Android JavaVM is unavailable".into(),
        ));
    }
    // SAFETY: `ndk_context` provides the process's live `JavaVM` pointer initialized by Tauri.
    Ok(unsafe { JavaVM::from_raw(vm_ptr.cast()) })
}

fn clear_exception(env: &Env<'_>) {
    if env.exception_check() {
        env.exception_clear();
    }
}

fn load_keystore<'local>(env: &mut Env<'local>) -> Result<JObject<'local>, AuthError> {
    let provider = env.new_string("AndroidKeyStore")?;
    let keystore = env
        .call_static_method(
            jni_str!("java/security/KeyStore"),
            jni_str!("getInstance"),
            jni_sig!("(Ljava/lang/String;)Ljava/security/KeyStore;"),
            &[JValue::Object(&provider)],
        )?
        .l()?;
    let null = JObject::null();
    env.call_method(
        &keystore,
        jni_str!("load"),
        jni_sig!("(Ljava/security/KeyStore$LoadStoreParameter;)V"),
        &[JValue::Object(&null)],
    )?;
    Ok(keystore)
}

fn delete_entry(env: &mut Env<'_>, keystore: &JObject<'_>, alias: &str) {
    if let Ok(j_alias) = env.new_string(alias) {
        let _ = env.call_method(
            keystore,
            jni_str!("deleteEntry"),
            jni_sig!("(Ljava/lang/String;)V"),
            &[JValue::Object(&j_alias)],
        );
    }
    clear_exception(env);
}

fn generate_keypair(
    env: &mut Env<'_>,
    alias: &str,
    algorithm: DpopAlgorithm,
    strongbox: bool,
) -> Result<(), jni::errors::Error> {
    let alg_name = match algorithm {
        DpopAlgorithm::MlDsa87 => "ML-DSA-87",
        DpopAlgorithm::MlDsa65 => "ML-DSA-65",
        DpopAlgorithm::MlDsa44 => "ML-DSA-44",
        DpopAlgorithm::Es512 | DpopAlgorithm::Es384 | DpopAlgorithm::Es256 => "EC",
    };
    let alg = env.new_string(alg_name)?;
    let provider = env.new_string("AndroidKeyStore")?;
    let kpg = env
        .call_static_method(
            jni_str!("java/security/KeyPairGenerator"),
            jni_str!("getInstance"),
            jni_sig!("(Ljava/lang/String;Ljava/lang/String;)Ljava/security/KeyPairGenerator;"),
            &[JValue::Object(&alg), JValue::Object(&provider)],
        )?
        .l()?;

    let j_alias = env.new_string(alias)?;
    let builder = env.new_object(
        jni_str!("android/security/keystore/KeyGenParameterSpec$Builder"),
        jni_sig!("(Ljava/lang/String;I)V"),
        &[JValue::Object(&j_alias), JValue::Int(PURPOSE_SIGN)],
    )?;

    match algorithm {
        DpopAlgorithm::MlDsa87 | DpopAlgorithm::MlDsa65 | DpopAlgorithm::MlDsa44 => {}
        DpopAlgorithm::Es512 | DpopAlgorithm::Es384 | DpopAlgorithm::Es256 => {
            let (curve_name, digest_name) = match algorithm {
                DpopAlgorithm::Es512 => ("secp521r1", "SHA-512"),
                DpopAlgorithm::Es384 => ("secp384r1", "SHA-384"),
                DpopAlgorithm::Es256 => ("secp256r1", "SHA-256"),
                DpopAlgorithm::MlDsa87 | DpopAlgorithm::MlDsa65 | DpopAlgorithm::MlDsa44 => {
                    unreachable!()
                }
            };
            let curve = env.new_string(curve_name)?;
            let ec_spec = env.new_object(
                jni_str!("java/security/spec/ECGenParameterSpec"),
                jni_sig!("(Ljava/lang/String;)V"),
                &[JValue::Object(&curve)],
            )?;
            let _ = env.call_method(
                &builder,
                jni_str!("setAlgorithmParameterSpec"),
                jni_sig!("(Ljava/security/spec/AlgorithmParameterSpec;)Landroid/security/keystore/KeyGenParameterSpec$Builder;"),
                &[JValue::Object(&ec_spec)],
            )?;

            let digest = env.new_string(digest_name)?;
            let digests = env.new_object_array(1, jni_str!("java/lang/String"), &digest)?;
            let _ = env.call_method(
                &builder,
                jni_str!("setDigests"),
                jni_sig!(
                    "([Ljava/lang/String;)Landroid/security/keystore/KeyGenParameterSpec$Builder;"
                ),
                &[JValue::Object(&digests)],
            )?;
        }
    }

    if strongbox {
        let _ = env.call_method(
            &builder,
            jni_str!("setIsStrongBoxBacked"),
            jni_sig!("(Z)Landroid/security/keystore/KeyGenParameterSpec$Builder;"),
            &[JValue::Bool(true)],
        )?;
    }

    let spec = env
        .call_method(
            &builder,
            jni_str!("build"),
            jni_sig!("()Landroid/security/keystore/KeyGenParameterSpec;"),
            &[],
        )?
        .l()?;

    let _ = env.call_method(
        &kpg,
        jni_str!("initialize"),
        jni_sig!("(Ljava/security/spec/AlgorithmParameterSpec;)V"),
        &[JValue::Object(&spec)],
    )?;
    let _ = env.call_method(
        &kpg,
        jni_str!("generateKeyPair"),
        jni_sig!("()Ljava/security/KeyPair;"),
        &[],
    )?;
    Ok(())
}

/// Checks via `android.security.keystore.KeyInfo` whether `alias` is actually inside secure
/// hardware (TEE or StrongBox) rather than assuming from the keystore provider name.
fn is_inside_secure_hardware(
    env: &mut Env<'_>,
    keystore: &JObject<'_>,
    alias: &str,
) -> Result<bool, jni::errors::Error> {
    let j_alias = env.new_string(alias)?;
    let null = JObject::null();
    let private_key = env
        .call_method(
            keystore,
            jni_str!("getKey"),
            jni_sig!("(Ljava/lang/String;[C)Ljava/security/Key;"),
            &[JValue::Object(&j_alias), JValue::Object(&null)],
        )?
        .l()?;
    if private_key.is_null() {
        return Ok(false);
    }
    let key_alg = env
        .call_method(
            &private_key,
            jni_str!("getAlgorithm"),
            jni_sig!("()Ljava/lang/String;"),
            &[],
        )?
        .l()?;
    let provider = env.new_string("AndroidKeyStore")?;
    let factory = env
        .call_static_method(
            jni_str!("java/security/KeyFactory"),
            jni_str!("getInstance"),
            jni_sig!("(Ljava/lang/String;Ljava/lang/String;)Ljava/security/KeyFactory;"),
            &[JValue::Object(&key_alg), JValue::Object(&provider)],
        )?
        .l()?;
    let key_info_class = env.find_class(jni_str!("android/security/keystore/KeyInfo"))?;
    let key_info = env
        .call_method(
            &factory,
            jni_str!("getKeySpec"),
            jni_sig!("(Ljava/security/Key;Ljava/lang/Class;)Ljava/security/spec/KeySpec;"),
            &[
                JValue::Object(&private_key),
                JValue::Object(&key_info_class),
            ],
        )?
        .l()?;
    env.call_method(
        &key_info,
        jni_str!("isInsideSecureHardware"),
        jni_sig!("()Z"),
        &[],
    )?
    .z()
}

fn export_public(
    env: &mut Env<'_>,
    keystore: &JObject<'_>,
    alias: &str,
    algorithm: DpopAlgorithm,
) -> Result<PublicKeyMaterial, AuthError> {
    let j_alias = env.new_string(alias)?;
    let cert = env
        .call_method(
            keystore,
            jni_str!("getCertificate"),
            jni_sig!("(Ljava/lang/String;)Ljava/security/cert/Certificate;"),
            &[JValue::Object(&j_alias)],
        )?
        .l()?;
    if cert.is_null() {
        return Err(AuthError::Credential(
            "DPoP certificate is missing from AndroidKeyStore".into(),
        ));
    }
    let public_key = env
        .call_method(
            &cert,
            jni_str!("getPublicKey"),
            jni_sig!("()Ljava/security/PublicKey;"),
            &[],
        )?
        .l()?;
    let encoded_obj = env
        .call_method(&public_key, jni_str!("getEncoded"), jni_sig!("()[B"), &[])?
        .l()?;
    let encoded_array = env.cast_local::<JByteArray>(encoded_obj)?;
    let encoded = env.convert_byte_array(encoded_array)?;
    spki_public_key(&encoded, algorithm)
}

pub(super) fn delete_key(alias: &str) {
    let Ok(vm) = jvm() else {
        return;
    };
    let _ = vm.attach_current_thread(|env| -> Result<(), AuthError> {
        let keystore = load_keystore(env)?;
        delete_entry(env, &keystore, alias);
        Ok(())
    });
}

pub(super) struct Key {
    alias: String,
    public: PublicKeyMaterial,
}

impl Key {
    pub(super) fn open_existing(alias: &str, algorithm: DpopAlgorithm) -> Result<Self, AuthError> {
        let vm = jvm()?;
        let public = vm.attach_current_thread(|env| -> Result<PublicKeyMaterial, AuthError> {
            let keystore = load_keystore(env)?;
            let j_alias = env.new_string(alias)?;
            let exists = env
                .call_method(
                    &keystore,
                    jni_str!("containsAlias"),
                    jni_sig!("(Ljava/lang/String;)Z"),
                    &[JValue::Object(&j_alias)],
                )?
                .z()?;
            if !exists {
                return Err(AuthError::Credential(
                    "persisted DPoP key is missing from AndroidKeyStore".into(),
                ));
            }
            export_public(env, &keystore, alias, algorithm)
        })?;
        Ok(Self {
            alias: alias.to_owned(),
            public,
        })
    }

    pub(super) fn open_or_create_legacy(alias: &str) -> Result<Self, AuthError> {
        let _guard = KEY_INIT
            .lock()
            .map_err(|error| AuthError::Credential(error.to_string()))?;
        if let Ok(existing) = Self::open_existing(alias, DpopAlgorithm::Es256) {
            return Ok(existing);
        }
        let (_, key) = Self::create_best(
            alias,
            &[
                (ProtectionTier::Hardware, DpopAlgorithm::Es256),
                (ProtectionTier::Software, DpopAlgorithm::Es256),
            ],
        )?;
        Ok(key)
    }

    pub(super) fn create_best(
        alias: &str,
        candidates: &[(ProtectionTier, DpopAlgorithm)],
    ) -> Result<(DpopAlgorithm, Self), AuthError> {
        let vm = jvm()?;
        let (algorithm, public) = vm.attach_current_thread(
            |env| -> Result<(DpopAlgorithm, PublicKeyMaterial), AuthError> {
                let keystore = load_keystore(env)?;
                for &(tier, algorithm) in candidates {
                    // Within the hardware tier, try StrongBox first for EC keys, then TEE.
                    // Do not assume StrongBox supports ML-DSA-65 (KeyMint 5+ TEE).
                    let strongbox_attempts: &[bool] = match (tier, algorithm) {
                        (
                            ProtectionTier::Hardware,
                            DpopAlgorithm::Es512 | DpopAlgorithm::Es384 | DpopAlgorithm::Es256,
                        ) => &[true, false],
                        _ => &[false],
                    };
                    for &strongbox in strongbox_attempts {
                        if generate_keypair(env, alias, algorithm, strongbox).is_err() {
                            clear_exception(env);
                            continue;
                        }
                        if tier == ProtectionTier::Hardware {
                            let hardware = is_inside_secure_hardware(env, &keystore, alias)
                                .unwrap_or_else(|_| {
                                    clear_exception(env);
                                    false
                                });
                            if !hardware {
                                delete_entry(env, &keystore, alias);
                                continue;
                            }
                        }
                        match export_public(env, &keystore, alias, algorithm) {
                            Ok(public) => return Ok((algorithm, public)),
                            Err(_) => {
                                clear_exception(env);
                                delete_entry(env, &keystore, alias);
                            }
                        }
                    }
                }
                Err(AuthError::Credential(
                    "AndroidKeyStore could not create a compatible DPoP key".into(),
                ))
            },
        )?;
        Ok((
            algorithm,
            Self {
                alias: alias.to_owned(),
                public,
            },
        ))
    }

    pub(super) fn public(&self) -> &PublicKeyMaterial {
        &self.public
    }

    pub(super) fn sign(&self, message: &[u8]) -> Result<Vec<u8>, AuthError> {
        let vm = jvm()?;
        let algorithm = self.public.algorithm();
        vm.attach_current_thread(|env| -> Result<Vec<u8>, AuthError> {
            let keystore = load_keystore(env)?;
            let j_alias = env.new_string(&self.alias)?;
            let null = JObject::null();
            let private_key = env
                .call_method(
                    &keystore,
                    jni_str!("getKey"),
                    jni_sig!("(Ljava/lang/String;[C)Ljava/security/Key;"),
                    &[JValue::Object(&j_alias), JValue::Object(&null)],
                )?
                .l()?;
            if private_key.is_null() {
                return Err(AuthError::Credential(
                    "DPoP key is missing from AndroidKeyStore".into(),
                ));
            }
            let sig_alg = match algorithm {
                DpopAlgorithm::MlDsa87 => "ML-DSA-87",
                DpopAlgorithm::MlDsa65 => "ML-DSA-65",
                DpopAlgorithm::MlDsa44 => "ML-DSA-44",
                DpopAlgorithm::Es512 => "SHA512withECDSA",
                DpopAlgorithm::Es384 => "SHA384withECDSA",
                DpopAlgorithm::Es256 => "SHA256withECDSA",
            };
            let alg = env.new_string(sig_alg)?;
            let sig = env
                .call_static_method(
                    jni_str!("java/security/Signature"),
                    jni_str!("getInstance"),
                    jni_sig!("(Ljava/lang/String;)Ljava/security/Signature;"),
                    &[JValue::Object(&alg)],
                )?
                .l()?;
            let _ = env.call_method(
                &sig,
                jni_str!("initSign"),
                jni_sig!("(Ljava/security/PrivateKey;)V"),
                &[JValue::Object(&private_key)],
            )?;
            let input = env.byte_array_from_slice(message)?;
            let _ = env.call_method(
                &sig,
                jni_str!("update"),
                jni_sig!("([B)V"),
                &[JValue::Object(&input)],
            )?;
            let raw_obj = env
                .call_method(&sig, jni_str!("sign"), jni_sig!("()[B"), &[])?
                .l()?;
            let raw_array = env.cast_local::<JByteArray>(raw_obj)?;
            let raw = env.convert_byte_array(raw_array)?;
            match algorithm {
                DpopAlgorithm::MlDsa87 | DpopAlgorithm::MlDsa65 | DpopAlgorithm::MlDsa44 => Ok(raw),
                DpopAlgorithm::Es512 => der_ecdsa_to_p1363(&raw, 66),
                DpopAlgorithm::Es384 => der_ecdsa_to_p1363(&raw, 48),
                DpopAlgorithm::Es256 => der_ecdsa_to_p1363(&raw, 32),
            }
        })
    }
}
