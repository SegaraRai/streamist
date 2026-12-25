//! The Android application, as native code reaches it. Tauri keeps it in `ndk-context` once a window
//! opens, and panics if it is there already. So when the media service starts without a window, it
//! goes in here instead.

use std::sync::{Arc, OnceLock};

use android_native_keyring_store::{AndroidContext, Store, by_store::store::StoreConfig};
use jni::{
    Env, jni_sig, jni_str,
    objects::{JClass, JObject, JString, JValue},
    refs::Global,
    strings::JNIStr,
    vm::JavaVM,
};

static CONTEXT: OnceLock<AndroidContext> = OnceLock::new();
static APPLICATION: OnceLock<Global<JObject<'static>>> = OnceLock::new();

/// Keeps the application of `context`, for a process that may never open a window.
pub fn provide(env: &mut Env<'_>, context: &JObject<'_>) -> keyring_core::Result<()> {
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
    if APPLICATION.get().is_none() {
        let application = application_of(env, context)
            .map_err(|error| keyring_core::Error::PlatformFailure(error.into()))?;
        let _ = APPLICATION.set(application);
    }
    Ok(())
}

fn application_of(
    env: &mut Env<'_>,
    context: &JObject<'_>,
) -> jni::errors::Result<Global<JObject<'static>>> {
    let application = env
        .call_method(
            context,
            jni_str!("getApplicationContext"),
            jni_sig!("()Landroid/content/Context;"),
            &[],
        )?
        .l()?;
    env.new_global_ref(application)
}

/// The application, whichever of the two holds it.
pub fn application<'local>(env: &mut Env<'local>) -> jni::errors::Result<JObject<'local>> {
    if let Some(application) = APPLICATION.get() {
        return env.new_local_ref(application);
    }
    // SAFETY: `ndk_context` holds a global reference to the application, which Tauri put there.
    let application =
        unsafe { JObject::from_raw(env, ndk_context::android_context().context().cast()) };
    env.new_local_ref(&application)
}

/// A class of the app. Threads of native code find only those of the system by themselves.
pub fn class<'local>(
    env: &mut Env<'local>,
    context: &JObject<'_>,
    name: &JNIStr,
) -> jni::errors::Result<JClass<'local>> {
    let loader = env
        .call_method(
            context,
            jni_str!("getClassLoader"),
            jni_sig!("()Ljava/lang/ClassLoader;"),
            &[],
        )?
        .l()?;
    let name = env.new_string(name.to_str())?;
    let class = env
        .call_method(
            &loader,
            jni_str!("loadClass"),
            jni_sig!("(Ljava/lang/String;)Ljava/lang/Class;"),
            &[JValue::Object(&name)],
        )?
        .l()?;
    env.cast_local::<JClass>(class)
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

/// What the user calls this device, or its model where the system does not say.
pub fn device_name() -> Option<String> {
    vm()?
        .attach_current_thread(|env| -> jni::errors::Result<Option<String>> {
            let application = application(env)?;
            let resolver = env
                .call_method(
                    &application,
                    jni_str!("getContentResolver"),
                    jni_sig!("()Landroid/content/ContentResolver;"),
                    &[],
                )?
                .l()?;
            let setting = env.new_string("device_name")?;
            let name = env
                .call_static_method(
                    jni_str!("android/provider/Settings$Global"),
                    jni_str!("getString"),
                    jni_sig!(
                        "(Landroid/content/ContentResolver;Ljava/lang/String;)Ljava/lang/String;"
                    ),
                    &[JValue::Object(&resolver), JValue::Object(&setting)],
                )?
                .l()?;
            let name = if name.is_null() {
                env.get_static_field(
                    jni_str!("android/os/Build"),
                    jni_str!("MODEL"),
                    jni_sig!("Ljava/lang/String;"),
                )?
                .l()?
            } else {
                name
            };
            if name.is_null() {
                return Ok(None);
            }
            env.cast_local::<JString>(name)?
                .try_to_string(env)
                .map(Some)
        })
        .ok()?
}

/// The languages the user prefers, the first one most, as `ja-JP,en-US`.
pub fn languages() -> Option<String> {
    vm()?
        .attach_current_thread(|env| -> jni::errors::Result<String> {
            let list = env
                .call_static_method(
                    jni_str!("android/os/LocaleList"),
                    jni_str!("getDefault"),
                    jni_sig!("()Landroid/os/LocaleList;"),
                    &[],
                )?
                .l()?;
            let tags = env
                .call_method(
                    &list,
                    jni_str!("toLanguageTags"),
                    jni_sig!("()Ljava/lang/String;"),
                    &[],
                )?
                .l()?;
            env.cast_local::<JString>(tags)?.try_to_string(env)
        })
        .ok()
}
