//! The media store as the Kotlin media service reads it: the native methods of `MediaFiles.kt`.
//! Kotlin names an open file by a number, and never holds a pointer or a credential.

use std::{
    collections::HashMap,
    sync::{
        LazyLock, Mutex, OnceLock,
        atomic::{AtomicI64, Ordering},
    },
    time::Duration,
};

use jni::{
    Env, EnvUnowned,
    errors::ThrowRuntimeExAndDefault,
    objects::{JByteArray, JClass, JObject, JString},
    sys::{jboolean, jint, jlong},
};

use crate::{
    android_context, android_log, backend,
    media_store::{MediaError, MediaReader, MediaRef, MediaStore, Read},
};

/// What the methods answer in place of a size or a length, as `MediaFiles.kt` has them.
const END: i32 = -1;
const WAITING: i32 = -2;
const MISSING: i32 = -3;
const FAILED: i32 = -4;

static STORE: OnceLock<MediaStore> = OnceLock::new();
static READERS: LazyLock<Mutex<HashMap<i64, MediaReader>>> = LazyLock::new(Mutex::default);
static LAST: AtomicI64 = AtomicI64::new(0);

/// Lets the media service read from the store.
pub fn provide(store: MediaStore) {
    let _ = STORE.set(store);
}

fn reader(file: i64) -> Result<MediaReader, MediaError> {
    let readers = READERS.lock().expect("no holder panics");
    readers.get(&file).cloned().ok_or(MediaError::Closed)
}

fn wait(millis: jlong) -> Duration {
    Duration::from_millis(millis.max(0).cast_unsigned())
}

fn code(error: MediaError) -> i32 {
    match error {
        MediaError::Missing => MISSING,
        MediaError::Closed | MediaError::SignedOut | MediaError::Unreachable => FAILED,
    }
}

/// Opens the media store without a window, for a service that Android started by itself. It
/// answers whether the store is there.
#[unsafe(no_mangle)]
extern "system" fn Java_app_streamist_playback_MediaFiles_start<'local>(
    mut env: EnvUnowned<'local>,
    _: JClass<'local>,
    context: JObject<'local>,
    data: JString<'local>,
    cache: JString<'local>,
) -> jboolean {
    let start = |env: &mut Env<'local>| -> jni::errors::Result<bool> {
        android_log::install_panic_hook();
        let data = data.try_to_string(env)?;
        let cache = cache.try_to_string(env)?;
        let opened = android_context::provide(env, &context)
            .map_err(|error| error.to_string())
            .and_then(|()| backend::open(crate::context().config(), data.as_ref(), cache.as_ref()));
        match opened {
            Ok(backend) => provide(backend.media),
            Err(error) => eprintln!("the media store could not start: {error}"),
        }
        Ok(STORE.get().is_some())
    };
    env.with_env(start).resolve::<ThrowRuntimeExAndDefault>()
}

/// Opens a file and answers its number, or 0 if it cannot be one or the store has not started.
#[unsafe(no_mangle)]
extern "system" fn Java_app_streamist_playback_MediaFiles_open<'local>(
    mut env: EnvUnowned<'local>,
    _: JClass<'local>,
    account: JString<'local>,
    profile: JString<'local>,
    path: JString<'local>,
) -> jlong {
    let open = |env: &mut Env<'local>| -> jni::errors::Result<jlong> {
        let media = MediaRef::new(
            &account.try_to_string(env)?,
            &profile.try_to_string(env)?,
            &path.try_to_string(env)?,
        );
        let (Some(store), Some(media)) = (STORE.get(), media) else {
            return Ok(0);
        };
        let reader = store.open(media);
        let file = LAST.fetch_add(1, Ordering::Relaxed) + 1;
        let mut readers = READERS.lock().expect("no holder panics");
        readers.insert(file, reader);
        Ok(file)
    };
    env.with_env(open).resolve::<ThrowRuntimeExAndDefault>()
}

#[unsafe(no_mangle)]
extern "system" fn Java_app_streamist_playback_MediaFiles_size<'local>(
    _: EnvUnowned<'local>,
    _: JClass<'local>,
    file: jlong,
    wait_millis: jlong,
) -> jlong {
    match reader(file).and_then(|reader| reader.size(wait(wait_millis))) {
        Ok(Some(size)) => size.cast_signed(),
        Ok(None) => WAITING.into(),
        Err(error) => code(error).into(),
    }
}

/// Reads into `buffer` from `start` on and answers how many bytes there are.
#[unsafe(no_mangle)]
extern "system" fn Java_app_streamist_playback_MediaFiles_read<'local>(
    mut env: EnvUnowned<'local>,
    _: JClass<'local>,
    file: jlong,
    offset: jlong,
    buffer: JByteArray<'local>,
    start: jint,
    length: jint,
    wait_millis: jlong,
) -> jint {
    /// The most that one call copies.
    const MOST: usize = 64 * 1024;

    let read = |env: &mut Env<'local>| -> jni::errors::Result<jint> {
        let mut bytes = vec![0; usize::try_from(length).unwrap_or(0).min(MOST)];
        let read = reader(file).and_then(|reader| {
            reader.read_at(offset.cast_unsigned(), &mut bytes, wait(wait_millis))
        });
        Ok(match read {
            Ok(Read::Bytes(read)) => {
                let bytes: Vec<_> = bytes[..read]
                    .iter()
                    .map(|byte| byte.cast_signed())
                    .collect();
                buffer.set_region(env, start, &bytes)?;
                read as jint
            }
            Ok(Read::End) => END,
            Ok(Read::Waiting) => WAITING,
            Err(error) => code(error),
        })
    };
    env.with_env(read).resolve::<ThrowRuntimeExAndDefault>()
}

#[unsafe(no_mangle)]
extern "system" fn Java_app_streamist_playback_MediaFiles_close<'local>(
    _: EnvUnowned<'local>,
    _: JClass<'local>,
    file: jlong,
) {
    let reader = READERS.lock().expect("no holder panics").remove(&file);
    if let Some(reader) = reader {
        reader.close();
    }
}
