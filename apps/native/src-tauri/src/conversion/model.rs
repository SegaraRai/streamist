use std::{
    collections::{BTreeMap, BTreeSet},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::Problem;

/// A claim that ends sooner is not worth starting on.
const LEAST_LEASE: Duration = Duration::from_secs(5 * 60);

/// An import of `account` to convert here.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Job {
    pub(super) account: String,
    pub(super) id: String,
    /// The items begun here. The server gives an item to nobody else for hours, so a restarted
    /// app must go on with the claim it had.
    #[serde(default)]
    pub(super) claims: BTreeMap<String, Claim>,
    /// The source files whose originals are kept for it.
    #[serde(default)]
    pub(super) files: BTreeSet<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Claim {
    pub(super) owner: String,
    pub(super) fence: i64,
    /// In milliseconds since 1970.
    pub(super) lease_expires_at: u64,
    /// What the transcoder is to do, with signed URLs that last as long as the claim.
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

/// Where a piece of an original belongs.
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
