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

/// `streamist-transcoder local INPUT`: read a batch request from stdin, transcode INPUT on this
/// machine, upload to the request's signed destinations and print the result as JSON.
///
/// This is the same contract Containers serve over HTTP, so local and cloud runs share every
/// encoder, artwork and verification path. Nothing here falls back to the cloud.
pub async fn convert_local() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args_os().skip(2).collect();
    let [input] = args.as_slice() else {
        return Err("usage: streamist-transcoder local INPUT < request.json > result.json".into());
    };
    let input = std::fs::canonicalize(PathBuf::from(input))?;
    if !input.is_file() {
        return Err("expected an input file".into());
    }
    let request: JobRequest = serde_json::from_reader(std::io::stdin().lock())?;
    let result = Executor::local()?.execute_local(&request, &input).await?;
    serde_json::to_writer(std::io::stdout().lock(), &result)?;
    Ok(())
}
