//! The media service as the host reaches it, and what it tells the host: the native methods of
//! `PlaybackHost.kt`.

use std::{
    collections::HashMap,
    sync::{
        LazyLock, Mutex,
        atomic::{AtomicI64, Ordering},
    },
};

use jni::{
    Env, EnvUnowned,
    errors::ThrowRuntimeExAndDefault,
    jni_sig, jni_str,
    objects::{JClass, JObject, JString, JValue},
    sys::{jboolean, jlong},
};
use serde_json::Value;
use tokio::sync::oneshot;

use crate::{android_context, android_log, backend};

use super::{super::session, host};

type Answer = Result<String, String>;

/// The commands that the service has yet to answer.
static CALLS: LazyLock<Mutex<HashMap<i64, oneshot::Sender<Answer>>>> =
    LazyLock::new(Mutex::default);
static LAST: AtomicI64 = AtomicI64::new(0);

fn take(call: i64) -> Option<oneshot::Sender<Answer>> {
    CALLS.lock().expect("no holder panics").remove(&call)
}

/// Has the service run a command, starting it if it does not run. `account` is the one whose track
/// it has, or had when it last ran.
pub(super) async fn run(
    command: &str,
    account: Option<&str>,
    args: &Value,
) -> Result<Value, String> {
    let call = LAST.fetch_add(1, Ordering::Relaxed) + 1;
    let (sender, answer) = oneshot::channel();
    CALLS.lock().expect("no holder panics").insert(call, sender);
    if let Err(error) = post(call, command, account, &args.to_string()) {
        take(call);
        return Err(error.to_string());
    }
    let answer = answer.await.map_err(|error| error.to_string())??;
    serde_json::from_str(&answer).map_err(|error| error.to_string())
}

/// Leaves a command to the main thread, where the player lives.
fn post(
    call: i64,
    command: &str,
    account: Option<&str>,
    args: &str,
) -> Result<(), jni::errors::Error> {
    let vm = android_context::vm().ok_or(jni::errors::Error::UninitializedJavaVM)?;
    vm.attach_current_thread(|env| {
        let context = android_context::application(env)?;
        let class = android_context::class(
            env,
            &context,
            jni_str!("app.streamist.playback.PlaybackHost"),
        )?;
        let command = env.new_string(command)?;
        let account = match account {
            Some(account) => env.new_string(account)?.into(),
            None => JObject::null(),
        };
        let args = env.new_string(args)?;
        env.call_static_method(
            &class,
            jni_str!("run"),
            jni_sig!(
                "(Landroid/content/Context;JLjava/lang/String;Ljava/lang/String;Ljava/lang/String;)V"
            ),
            &[
                JValue::Object(&context),
                JValue::Long(call),
                JValue::Object(&command),
                JValue::Object(&account),
                JValue::Object(&args),
            ],
        )?;
        Ok(())
    })
}

/// Starts the host for a service that Android started by itself; with a window, it runs already.
/// It answers whether the host is there.
#[unsafe(no_mangle)]
extern "system" fn Java_app_streamist_playback_PlaybackHost_begin<'local>(
    mut env: EnvUnowned<'local>,
    _: JClass<'local>,
    context: JObject<'local>,
    data: JString<'local>,
    cache: JString<'local>,
) -> jboolean {
    let begin = |env: &mut Env<'local>| -> jni::errors::Result<bool> {
        android_log::install_panic_hook();
        let data = data.try_to_string(env)?;
        let cache = cache.try_to_string(env)?;
        let started = android_context::provide(env, &context)
            .map_err(|error| error.to_string())
            .and_then(|()| backend::open(crate::context().config(), data.as_ref(), cache.as_ref()))
            .and_then(|backend| host::start_without_window(&backend));
        if let Err(error) = &started {
            eprintln!("the player could not start: {error}");
        }
        Ok(started.is_ok())
    };
    env.with_env(begin).resolve::<ThrowRuntimeExAndDefault>()
}

/// Takes an event of the service, with its JSON.
#[unsafe(no_mangle)]
extern "system" fn Java_app_streamist_playback_PlaybackHost_tell<'local>(
    mut env: EnvUnowned<'local>,
    _: JClass<'local>,
    event: JString<'local>,
    payload: JString<'local>,
) {
    let tell = |env: &mut Env<'local>| -> jni::errors::Result<()> {
        let event = event.try_to_string(env)?;
        let payload: Value = serde_json::from_str(&payload.try_to_string(env)?).unwrap_or_default();
        match event.as_str() {
            "network" => session::network_changed(payload),
            "closed" => session::closed(),
            _ => session::tell(&format!("playback://{event}"), payload),
        }
        Ok(())
    };
    env.with_env(tell).resolve::<ThrowRuntimeExAndDefault>();
}

/// Takes the answer to a command: its JSON, or why it failed.
#[unsafe(no_mangle)]
extern "system" fn Java_app_streamist_playback_PlaybackHost_answer<'local>(
    mut env: EnvUnowned<'local>,
    _: JClass<'local>,
    call: jlong,
    result: JString<'local>,
    failed: jboolean,
) {
    let answer = |env: &mut Env<'local>| -> jni::errors::Result<()> {
        let result = result.try_to_string(env)?;
        if let Some(call) = take(call) {
            let _ = call.send(if failed { Err(result) } else { Ok(result) });
        }
        Ok(())
    };
    env.with_env(answer).resolve::<ThrowRuntimeExAndDefault>();
}
