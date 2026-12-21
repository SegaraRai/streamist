//! Android Keystore non-exportable EC P-256 key, preferring StrongBox with TEE fallback.

use std::sync::Mutex;

use jni::{
    Env, jni_sig, jni_str,
    objects::{JByteArray, JObject, JValue},
    vm::JavaVM,
};

use crate::auth::AuthError;

use super::{PublicCoordinates, der_ecdsa_to_p1363, spki_p256_coordinates};

/// Serializes first-time key creation across `AuthManager` instances in the same process.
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

fn generate_keypair(
    env: &mut Env<'_>,
    alias: &str,
    strongbox: bool,
) -> Result<(), jni::errors::Error> {
    let alg = env.new_string("EC")?;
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

    let curve = env.new_string("secp256r1")?;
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

    let sha256 = env.new_string("SHA-256")?;
    let digests = env.new_object_array(1, jni_str!("java/lang/String"), &sha256)?;
    let _ = env.call_method(
        &builder,
        jni_str!("setDigests"),
        jni_sig!("([Ljava/lang/String;)Landroid/security/keystore/KeyGenParameterSpec$Builder;"),
        &[JValue::Object(&digests)],
    )?;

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

fn export_public(
    env: &mut Env<'_>,
    keystore: &JObject<'_>,
    alias: &str,
) -> Result<PublicCoordinates, AuthError> {
    let j_alias = env.new_string(alias)?;
    let cert = env
        .call_method(
            keystore,
            jni_str!("getCertificate"),
            jni_sig!("(Ljava/lang/String;)Ljava/security/cert/Certificate;"),
            &[JValue::Object(&j_alias)],
        )?
        .l()?;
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
    spki_p256_coordinates(&encoded)
}

pub(super) struct Key {
    alias: String,
    public: PublicCoordinates,
}

impl Key {
    pub(super) fn open(alias: &str) -> Result<Self, AuthError> {
        let _guard = KEY_INIT
            .lock()
            .map_err(|error| AuthError::Credential(error.to_string()))?;
        let vm = jvm()?;
        let public = vm.attach_current_thread(|env| -> Result<PublicCoordinates, AuthError> {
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
            if !exists && generate_keypair(env, alias, true).is_err() {
                if env.exception_check() {
                    env.exception_clear();
                }
                generate_keypair(env, alias, false)?;
            }
            export_public(env, &keystore, alias)
        })?;
        Ok(Self {
            alias: alias.to_owned(),
            public,
        })
    }

    pub(super) fn public(&self) -> &PublicCoordinates {
        &self.public
    }

    pub(super) fn sign(&self, message: &[u8]) -> Result<[u8; 64], AuthError> {
        let vm = jvm()?;
        vm.attach_current_thread(|env| -> Result<[u8; 64], AuthError> {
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
            let alg = env.new_string("SHA256withECDSA")?;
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
            let der_obj = env
                .call_method(&sig, jni_str!("sign"), jni_sig!("()[B"), &[])?
                .l()?;
            let der_array = env.cast_local::<JByteArray>(der_obj)?;
            let der = env.convert_byte_array(der_array)?;
            der_ecdsa_to_p1363(&der)
        })
    }
}
