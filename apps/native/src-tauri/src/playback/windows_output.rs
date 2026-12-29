#![cfg(target_os = "windows")]

use std::{
    sync::{Arc, Condvar, Mutex, MutexGuard},
    thread,
    time::{Duration, Instant},
};

use windows::{
    Win32::{
        Media::Audio::{
            AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, IAudioClient, IAudioRenderClient,
            IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, eConsole, eRender,
        },
        System::Com::{
            CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree,
            CoUninitialize,
        },
    },
    core::Result,
};

/// Lead time for an idle audio output device to wake up (including ~100 ms WASAPI open overhead).
const WAKE: Duration = Duration::from_millis(400);

/// Duration to keep playing silence after playback pauses/stops before closing the stream so
/// Windows can enter sleep mode.
const LINGER: Duration = Duration::from_secs(30);

/// WASAPI silence buffer duration (in 100 ns units) and refill interval.
const BUFFER: i64 = 10_000_000;
const REFILL: Duration = Duration::from_millis(250);

/// Keeps the default WASAPI audio output active by streaming silence. Windows `MediaPlayer` closes
/// its audio stream on every track load and pause, causing some devices (such as USB DACs) to
/// sleep and clip the beginning of the next track.
#[derive(Default)]
pub(super) struct AwakeOutput(Arc<Shared>);

#[derive(Default)]
struct Shared {
    /// `None` when no background silence stream is running.
    hold: Mutex<Option<Hold>>,
    changed: Condvar,
}

impl Shared {
    fn hold(&self) -> MutexGuard<'_, Option<Hold>> {
        self.hold.lock().expect("no holder panics")
    }
}

struct Hold {
    awake_at: Instant,
    /// Deadline to close the silence stream once playback has stopped.
    ends_at: Option<Instant>,
}

impl Hold {
    fn new(now: Instant) -> Self {
        Self {
            awake_at: now + WAKE,
            ends_at: None,
        }
    }

    /// Cancels any pending shutdown and returns remaining wait time until the output is awake.
    fn keep(&mut self, now: Instant) -> Duration {
        self.ends_at = None;
        self.awake_at.saturating_duration_since(now)
    }

    /// Schedules shutdown after `LINGER` if not already scheduled.
    fn release(&mut self, now: Instant) {
        self.ends_at.get_or_insert(now + LINGER);
    }

    fn over(&self, now: Instant) -> bool {
        self.ends_at.is_some_and(|end| end <= now)
    }
}

impl AwakeOutput {
    /// Starts or retains the silence stream and returns how long to wait before starting audio.
    pub(super) fn keep(&self) -> Duration {
        let now = Instant::now();
        let mut hold = self.0.hold();
        if let Some(hold) = &mut *hold {
            return hold.keep(now);
        }
        let shared = self.0.clone();
        let thread = thread::Builder::new().name("awake-output".into());
        if let Err(error) = thread.spawn(move || play_silence(&shared)) {
            log::warn!("could not keep the audio output awake: {error}");
            return Duration::ZERO;
        }
        hold.insert(Hold::new(now)).keep(now)
    }

    /// Allows the silence stream to close after `LINGER` unless `keep` is called again.
    pub(super) fn release(&self) {
        if let Some(hold) = &mut *self.0.hold() {
            hold.release(Instant::now());
        }
    }
}

impl Drop for AwakeOutput {
    fn drop(&mut self) {
        if let Some(hold) = &mut *self.0.hold() {
            hold.ends_at = Some(Instant::now());
        }
        self.0.changed.notify_all();
    }
}

/// Background thread loop that feeds silence to the current default output until the hold expires.
fn play_silence(shared: &Shared) {
    let _com = Com::enter();
    let mut silence = None;
    loop {
        // Ignore missing audio endpoints; retry each tick in case a device is connected later.
        silence = Silence::refilled(silence.take()).ok();
        let mut hold = shared.hold();
        if hold.as_ref().is_none_or(|hold| hold.over(Instant::now())) {
            *hold = None;
            return;
        }
        let _hold = shared
            .changed
            .wait_timeout(hold, REFILL)
            .expect("no holder panics");
    }
}

/// RAII guard for COM initialization on the current thread.
struct Com(bool);

impl Com {
    fn enter() -> Self {
        // SAFETY: what it hands out is dropped before `Com` is.
        Self(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: it was entered on this thread.
            unsafe { CoUninitialize() };
        }
    }
}

/// Active WASAPI silent audio render stream.
struct Silence {
    device: String,
    client: IAudioClient,
    renderer: IAudioRenderClient,
    frames: u32,
}

impl Silence {
    /// Refills the existing silence buffer, or opens a new stream if the default output device changed.
    fn refilled(silence: Option<Self>) -> Result<Self> {
        let (device, id) = default_output()?;
        if let Some(silence) = silence.filter(|silence| silence.device == id)
            && silence.refill().is_ok()
        {
            return Ok(silence);
        }
        Self::open(&device, id)
    }

    fn open(device: &IMMDevice, id: String) -> Result<Self> {
        // SAFETY: the format is what `GetMixFormat` allocated, and is freed once.
        let (client, renderer, frames) = unsafe {
            let client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
            let format = client.GetMixFormat()?;
            let opened = client.Initialize(AUDCLNT_SHAREMODE_SHARED, 0, BUFFER, 0, format, None);
            CoTaskMemFree(Some(format.cast_const().cast()));
            opened?;
            let renderer: IAudioRenderClient = client.GetService()?;
            let frames = client.GetBufferSize()?;
            (client, renderer, frames)
        };
        let silence = Self {
            device: id,
            client,
            renderer,
            frames,
        };
        silence.refill()?;
        // SAFETY: the stream is initialized.
        unsafe { silence.client.Start()? };
        Ok(silence)
    }

    fn refill(&self) -> Result<()> {
        // SAFETY: what is asked for has room, and the flag spares writing to it.
        unsafe {
            let free = self.frames - self.client.GetCurrentPadding()?;
            if free > 0 {
                self.renderer.GetBuffer(free)?;
                self.renderer
                    .ReleaseBuffer(free, AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)?;
            }
        }
        Ok(())
    }
}

/// Returns the default console audio render endpoint and its device ID.
fn default_output() -> Result<(IMMDevice, String)> {
    // SAFETY: the ID is a string that `GetId` allocated, and is freed once.
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let device = devices.GetDefaultAudioEndpoint(eRender, eConsole)?;
        let id = device.GetId()?;
        let name = String::from_utf16_lossy(id.as_wide());
        CoTaskMemFree(Some(id.as_ptr().cast_const().cast()));
        Ok((device, name))
    }
}

#[cfg(test)]
mod tests {
    use super::{Duration, Hold, Instant, LINGER, WAKE};

    #[test]
    fn music_waits_only_for_an_output_that_slept() {
        let start = Instant::now();
        let mut hold = Hold::new(start);
        assert_eq!(hold.keep(start), WAKE);
        assert_eq!(hold.keep(start + WAKE / 4), WAKE * 3 / 4);
        assert_eq!(hold.keep(start + WAKE), Duration::ZERO);
        // Resuming within the linger window requires no additional wake delay.
        hold.release(start + WAKE * 2);
        assert_eq!(hold.keep(start + WAKE * 3), Duration::ZERO);
        assert!(!hold.over(start + WAKE * 3 + LINGER * 2));
    }

    #[test]
    fn the_output_may_sleep_a_while_after_the_music_stopped_first() {
        let start = Instant::now();
        let mut hold = Hold::new(start);
        assert!(!hold.over(start + LINGER * 2));
        hold.release(start);
        hold.release(start + LINGER / 2);
        assert!(!hold.over(start + LINGER / 2));
        assert!(hold.over(start + LINGER));
    }
}
