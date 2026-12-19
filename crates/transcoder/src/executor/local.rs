use std::{error::Error, path::PathBuf, time::Duration};

use super::{Executor, verify_runtime};
use crate::{config::Config, contract::JobRequest};

impl Executor {
    pub fn local() -> Result<Self, Box<dyn Error>> {
        let mut config = Config::from_env()?;
        if std::env::var_os("JOB_TIMEOUT_SECONDS").is_none() {
            // A local album can be much longer than a container request is allowed to run.
            config.max_duration = Duration::from_secs(6 * 60 * 60);
        }
        verify_runtime()?;
        Ok(Self::new(config)?)
    }
}

/// `streamist-transcoder local [INPUT]`: read a request from stdin, run it on this machine, upload
/// any outputs to the request's signed destinations, and print the result as JSON.
///
/// With `INPUT`, reads that local file; without `INPUT`, downloads `request.input.url` (used for
/// local metadata backfill and image refreshes against originals already stored in R2).
pub async fn convert_local() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args_os().skip(2).collect();
    let request: JobRequest = serde_json::from_reader(std::io::stdin().lock())?;
    let executor = Executor::local()?;
    let result = match args.as_slice() {
        [] => executor.execute_remote(&request).await?,
        [input] => {
            let input = std::fs::canonicalize(PathBuf::from(input))?;
            if !input.is_file() {
                return Err("expected an input file".into());
            }
            executor.execute_local(&request, &input).await?
        }
        _ => {
            return Err(
                "usage: streamist-transcoder local [INPUT] < request.json > result.json".into(),
            );
        }
    };
    serde_json::to_writer(std::io::stdout().lock(), &result)?;
    Ok(())
}
