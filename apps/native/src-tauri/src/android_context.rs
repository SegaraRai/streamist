//! The Android application, as native code reaches it. Tauri keeps it in `ndk-context` once a window
//! opens, and panics if it is there already. So when the media service starts without a window, it
//! goes in here instead.

use std::sync::{Arc, OnceLock};

use android_native_keyring_store::{AndroidContext, Store, by_store::store::StoreConfig};
use jni::{Env, objects::JObject, vm::JavaVM};

static CONTEXT: OnceLock<AndroidContext> = OnceLock::new();

/// Keeps the application of `context`, for a process that may never open a window.
pub fn provide(env: &Env<'_>, context: &JObject<'_>) -> keyring_core::Result<()> {
    if CONTEXT.get().is_none() {
        // SAFETY: both pointers come from the native call under way, on this thread, and the raw
        // types of the two versions are the same.
        let (mut env, context) = unsafe {
            let env = jni_021::JNIEnv::from_raw(env.get_raw().cast())
                .map_err(|error| keyring_core::Error::PlatformFailure(error.into()))?;
            (
                env,
                jni_021::objects::JObject::from_raw(context.as_raw().cast()),
            )
        };
        let _ = CONTEXT.set(AndroidContext::new(&mut env, &context)?);
    }
    Ok(())
}

pub fn vm() -> Option<JavaVM> {
    if let Ok(vm) = JavaVM::singleton() {
        return Some(vm);
    }
    let vm = ndk_context::android_context().vm();
    // SAFETY: `ndk_context` holds the live `JavaVM` of the process, which Tauri put there.
    (!vm.is_null()).then(|| unsafe { JavaVM::from_raw(vm.cast()) })
}

/// The store of the credentials, which is the same with and without a window.
pub fn credential_store() -> keyring_core::Result<Arc<Store>> {
    match CONTEXT.get() {
        Some(context) => Store::new_with_context(context.clone(), StoreConfig::default()),
        None => Store::new(),
    }
}
