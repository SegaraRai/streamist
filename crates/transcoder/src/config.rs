use std::{env, net::SocketAddr, time::Duration};

#[derive(Debug, Clone)]
pub struct Config {
    pub release_id: String,
    pub bind_addr: SocketAddr,
    pub concurrency: usize,
    pub max_input_bytes: u64,
    pub max_output_bytes: u64,
    pub max_duration: Duration,
    pub max_idempotency_entries: usize,
    pub allow_http_localhost: bool,
    /// Audio ranges encoded in parallel; unset uses half the cores.
    pub audio_workers: Option<usize>,
    /// Longest audio source accepted; unset accepts any length.
    pub max_audio_duration: Option<Duration>,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        Ok(Self {
            release_id: value("RELEASE_ID", "local"),
            bind_addr: value("BIND_ADDR", "0.0.0.0:8080")
                .parse()
                .map_err(|e| format!("BIND_ADDR must be a socket address: {e}"))?,
            concurrency: parse("MAX_CONCURRENCY", 1usize)?,
            max_input_bytes: parse("MAX_INPUT_BYTES", 2_147_483_648u64)?,
            max_output_bytes: parse("MAX_OUTPUT_BYTES", 2_147_483_648u64)?,
            max_duration: Duration::from_secs(parse("JOB_TIMEOUT_SECONDS", 900u64)?),
            max_idempotency_entries: parse("MAX_IDEMPOTENCY_ENTRIES", 10_000usize)?,
            allow_http_localhost: value("ALLOW_HTTP_LOCALHOST", "false")
                .parse()
                .map_err(|e| format!("ALLOW_HTTP_LOCALHOST must be true or false: {e}"))?,
            audio_workers: optional::<usize>("AUDIO_WORKERS")?.filter(|&workers| workers > 0),
            max_audio_duration: optional("MAX_AUDIO_SECONDS")?.map(Duration::from_secs),
        })
    }
}

fn value(name: &str, default: &str) -> String {
    env::var(name).unwrap_or_else(|_| default.to_owned())
}

fn parse<T>(name: &str, default: T) -> Result<T, String>
where
    T: std::str::FromStr + std::fmt::Display,
    T::Err: std::fmt::Display,
{
    env::var(name)
        .unwrap_or_else(|_| default.to_string())
        .parse()
        .map_err(|e| format!("{name} is invalid: {e}"))
}

fn optional<T>(name: &str) -> Result<Option<T>, String>
where
    T: std::str::FromStr,
    T::Err: std::fmt::Display,
{
    env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .map(|value| value.parse().map_err(|e| format!("{name} is invalid: {e}")))
        .transpose()
}
