//! JNI bridge exposing `MediaStore` to the Kotlin media service (`MediaFiles.kt`).
//! Kotlin references open files via opaque integer IDs and never handles raw pointers or credentials.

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
    objects::{JByteArray, JClass, JString},
    sys::{jint, jlong},
};

use crate::media_store::{MediaError, MediaReader, MediaRef, MediaStore, Read};

/// Sentinel return codes matching `MediaFiles.kt`.
const END: i32 = -1;
const WAITING: i32 = -2;
const MISSING: i32 = -3;
const FAILED: i32 = -4;

static STORE: OnceLock<MediaStore> = OnceLock::new();
static READERS: LazyLock<Mutex<HashMap<i64, MediaReader>>> = LazyLock::new(Mutex::default);
static LAST: AtomicI64 = AtomicI64::new(0);

/// Registers the `MediaStore` instance for JNI file reads from the media service.
pub(super) fn provide(store: MediaStore) {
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

/// Opens a media file and returns its opaque handle ID, or `0` on invalid input or before initialization.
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

/// Reads up to `length` bytes at `offset` into `buffer` starting at `start`, returning byte count or sentinel code.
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
    /// Maximum bytes copied per JNI read call.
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
