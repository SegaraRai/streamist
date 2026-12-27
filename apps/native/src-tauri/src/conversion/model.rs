use std::{
    collections::{BTreeMap, BTreeSet},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::Problem;

/// Minimum remaining lease duration required to start or resume a claimed item.
const LEAST_LEASE: Duration = Duration::from_secs(5 * 60);

/// Local conversion job for an account's import.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Job {
    pub(super) account: String,
    pub(super) id: String,
    /// Active item claims held by this device. Because server leases last for hours, a restarted
    /// app must resume its existing claims.
    #[serde(default)]
    pub(super) claims: BTreeMap<String, Claim>,
    /// Source file IDs whose original files are staged locally for this job.
    #[serde(default)]
    pub(super) files: BTreeSet<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Claim {
    pub(super) owner: String,
    pub(super) fence: i64,
    /// Lease expiration timestamp in milliseconds since Unix epoch.
    pub(super) lease_expires_at: u64,
    /// Transcoder request payload, containing signed URLs valid for the duration of the lease.
    pub(super) request: Value,
}

impl Claim {
    pub(super) fn is_usable(&self) -> bool {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        Duration::from_millis(self.lease_expires_at) > now + LEAST_LEASE
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Item {
    pub(super) item_id: String,
    pub(super) source_file_id: String,
    pub(super) status: String,
}

/// Metadata locating a chunk of a staged original upload file.
pub(super) struct Piece {
    pub(super) account: String,
    pub(super) file: String,
    pub(super) offset: u64,
    pub(super) size: u64,
}

pub(super) fn parse<T: serde::de::DeserializeOwned>(value: &Value) -> Result<T, Problem> {
    T::deserialize(value).map_err(|error| Problem::Interrupted(error.to_string()))
}

pub(super) fn unexpected(status: u16) -> Problem {
    if status == 401 {
        Problem::SignedOut
    } else {
        Problem::Interrupted(format!("the server answered with status {status}"))
    }
}
