#[cfg(target_os = "windows")]
use std::path::Path;
use std::sync::OnceLock;

use fetchlet::{ConsoleLevel, ConsoleMessage};
use log::{Level, LevelFilter, Log, Metadata, Record};

#[cfg(target_os = "windows")]
use super::file::LogFile;

struct Logger {
    /// `None` if the file could not be opened.
    #[cfg(target_os = "windows")]
    file: Option<LogFile>,
}

static LOGGER: OnceLock<Logger> = OnceLock::new();

/// Starts logging to logcat. The window and the media service each call this, in either order.
#[cfg(not(target_os = "windows"))]
pub fn install() {
    start(Logger {});
}

/// Starts logging to a file in `folder`.
#[cfg(target_os = "windows")]
pub fn install(folder: &Path) {
    let (file, error) = match LogFile::open(folder) {
        Ok(file) => (Some(file), None),
        Err(error) => (None, Some(error)),
    };
    start(Logger { file });
    if let Some(error) = error {
        log::warn!("could not open the log file: {error}");
    }
}

fn start(logger: Logger) {
    if LOGGER.set(logger).is_err() {
        return;
    }
    let logger = LOGGER.get().expect("the logger was just set");
    if log::set_logger(logger).is_ok() {
        log::set_max_level(LevelFilter::Info);
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        logger.keep(Level::Error, "panic", &info.to_string());
        previous(info);
    }));
}

/// Logs what the JavaScript of `target` writes to its console.
pub fn console(target: &str, message: &ConsoleMessage<'_>) {
    log::log!(target: target, level_of(message.level()), "{}", message.text());
}

fn level_of(level: ConsoleLevel) -> Level {
    match level {
        ConsoleLevel::Debug => Level::Debug,
        ConsoleLevel::Log | ConsoleLevel::Info => Level::Info,
        ConsoleLevel::Warn => Level::Warn,
        ConsoleLevel::Error => Level::Error,
    }
}

/// The most detailed level kept for `target`. Dependencies report only problems: their details
/// are many, and may hold the URLs and headers of requests.
fn limit(target: &str) -> LevelFilter {
    if target.starts_with("streamist") {
        LevelFilter::Info
    } else {
        LevelFilter::Warn
    }
}

impl Logger {
    /// Writes a message to where it outlives the process.
    fn keep(&self, level: Level, target: &str, text: &str) {
        #[cfg(target_os = "android")]
        super::android::write(level, &format!("{target}: {text}"));
        #[cfg(target_os = "windows")]
        if let Some(file) = &self.file {
            let _ = file.write(&format!("{} {level:<5} {target}: {text}", now()));
        }
        #[cfg(not(any(target_os = "android", target_os = "windows")))]
        let _ = (level, target, text);
    }
}

impl Log for Logger {
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        metadata.level() <= limit(metadata.target())
    }

    fn log(&self, record: &Record<'_>) {
        if !self.enabled(record.metadata()) {
            return;
        }
        let (level, target) = (record.level(), record.target());
        let text = record.args().to_string();
        self.keep(level, target, &text);
        // For development. Unlike `eprintln!`, a closed stderr does not panic here.
        #[cfg(not(target_os = "android"))]
        {
            use std::io::Write;
            let _ = writeln!(std::io::stderr(), "{level:<5} {target}: {text}");
        }
    }

    fn flush(&self) {}
}

/// The current time in UTC, as in `2026-01-02T03:04:05.678Z`.
#[cfg(target_os = "windows")]
fn now() -> String {
    // SAFETY: the function has no preconditions.
    let now = unsafe { windows::Win32::System::SystemInformation::GetSystemTime() };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond, now.wMilliseconds
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_problems_of_dependencies() {
        assert_eq!(limit("streamist_native_lib::web"), LevelFilter::Info);
        assert_eq!(limit("streamist::playback"), LevelFilter::Info);
        assert_eq!(limit("reqwest::connect"), LevelFilter::Warn);
    }
}
