use std::{
    collections::BTreeMap,
    io::{Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use serde_json::{Value, json};
use tokio::sync::Notify;

use super::{
    Backend, Problem, Transcoder,
    model::{Claim, Item, Job, Piece, parse, unexpected},
};

const RECORD: &str = "conversions.json";

/// Backoff delays (in seconds) between retry passes after transient failures.
const RETRY_DELAYS: [u64; 4] = [30, 60, 120, 300];

/// Number of attempts to report a finished transcode result before giving up on the pass.
const REPORT_ATTEMPTS: u32 = 5;

/// Retention period before uncommitted staged original files are deleted.
const ABANDONED_AFTER: Duration = Duration::from_secs(7 * 24 * 60 * 60);

struct Inner<B> {
    record: PathBuf,
    /// Directory containing staged original files, partitioned into per-account subdirectories.
    inputs: PathBuf,
    jobs: Mutex<Vec<Job>>,
    backend: B,
    wake: Notify,
}

pub struct Conversions<B = Transcoder>(Arc<Inner<B>>);

impl<B> Clone for Conversions<B> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Outcome {
    Done,
    /// At least one item failed; its staged original is kept for retries.
    Failed,
    /// Remaining work is deferred to a later pass.
    Later,
}

impl<B: Backend> Conversions<B> {
    pub(super) fn open(data: &Path, backend: B) -> std::io::Result<Self> {
        let record = data.join(RECORD);
        let jobs = match std::fs::read(&record) {
            Ok(jobs) => serde_json::from_slice(&jobs).unwrap_or_else(|error| {
                log::warn!("could not read {RECORD}: {error}");
                Vec::new()
            }),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(error) => return Err(error),
        };
        let inputs = data.join("conversions");
        std::fs::create_dir_all(&inputs)?;
        let conversions = Self(Arc::new(Inner {
            record,
            inputs,
            jobs: Mutex::new(jobs),
            backend,
            wake: Notify::new(),
        }));
        conversions.remove_unneeded_inputs();
        Ok(conversions)
    }

    pub(super) fn jobs(&self) -> Vec<Job> {
        self.0.jobs.lock().expect("no change panics").clone()
    }

    pub(super) fn change(&self, change: impl FnOnce(&mut Vec<Job>)) {
        let mut jobs = self.0.jobs.lock().expect("no change panics");
        change(&mut jobs);
        let written = serde_json::to_vec(&*jobs)
            .map_err(std::io::Error::from)
            .and_then(|jobs| {
                let unfinished = self.0.record.with_added_extension("new");
                std::fs::write(&unfinished, jobs)?;
                std::fs::rename(&unfinished, &self.0.record)
            });
        if let Err(error) = written {
            log::error!("could not record the conversions: {error}");
        }
    }

    pub(super) fn set_claim(&self, job: &Job, item: &str, claim: Option<Claim>) {
        self.change(|jobs| {
            let Some(job) = jobs
                .iter_mut()
                .find(|known| known.account == job.account && known.id == job.id)
            else {
                return;
            };
            match claim {
                Some(claim) => {
                    job.claims.insert(item.to_owned(), claim);
                }
                None => {
                    job.claims.remove(item);
                }
            }
        });
    }

    pub(super) fn input(&self, account: &str, file: &str) -> PathBuf {
        self.0.inputs.join(account).join(file)
    }

    /// Appends a chunk of a staged original upload file; renames it into place once complete.
    pub(super) fn receive(&self, piece: &Piece, bytes: &[u8]) -> std::io::Result<()> {
        let input = self.input(&piece.account, &piece.file);
        let unfinished = input.with_added_extension("part");
        std::fs::create_dir_all(self.0.inputs.join(&piece.account))?;
        let mut file = std::fs::File::options()
            .create(true)
            .write(true)
            .truncate(piece.offset == 0)
            .open(&unfinished)?;
        if file.seek(SeekFrom::End(0))? != piece.offset {
            return Err(std::io::Error::other("a piece is missing"));
        }
        file.write_all(bytes)?;
        if piece.offset + bytes.len() as u64 == piece.size {
            file.sync_all()?;
            drop(file);
            std::fs::rename(&unfinished, &input)?;
        }
        Ok(())
    }

    pub(super) fn remove_unneeded_inputs(&self) {
        let jobs = self.jobs();
        for account in std::fs::read_dir(&self.0.inputs)
            .into_iter()
            .flatten()
            .flatten()
        {
            let name = account.file_name();
            for file in std::fs::read_dir(account.path())
                .into_iter()
                .flatten()
                .flatten()
            {
                let needed = file.file_name().to_str().is_some_and(|file| {
                    jobs.iter()
                        .any(|job| *job.account == *name && job.files.contains(file))
                });
                // Its import may not be committed yet.
                let recent = file
                    .metadata()
                    .and_then(|data| data.modified())
                    .is_ok_and(|at| at.elapsed().unwrap_or_default() < ABANDONED_AFTER);
                if !needed && !recent {
                    remove(&file.path());
                }
            }
        }
    }

    /// Registers import job `id` with its locally staged source `files`. Jobs handled server-side
    /// are dropped when queried.
    pub(super) fn add(&self, account: &str, id: &str, files: Vec<String>) {
        self.change(|jobs| {
            let known = jobs
                .iter_mut()
                .find(|job| job.account == account && job.id == id);
            match known {
                Some(job) => {
                    job.files.extend(files);
                }
                None => {
                    jobs.push(Job {
                        account: account.to_owned(),
                        id: id.to_owned(),
                        claims: BTreeMap::new(),
                        files: files.into_iter().collect(),
                    });
                }
            }
        });
        self.0.wake.notify_one();
    }

    pub(super) async fn run(self) {
        let mut failures = 0;
        loop {
            match self.pass().await {
                Outcome::Done | Outcome::Failed => {
                    failures = 0;
                    self.0.wake.notified().await;
                }
                Outcome::Later => {
                    let delay = RETRY_DELAYS[failures.min(RETRY_DELAYS.len() - 1)];
                    failures += 1;
                    tokio::select! {
                        () = self.0.wake.notified() => {
                            failures = 0;
                        }
                        () = tokio::time::sleep(Duration::from_secs(delay)) => {}
                    }
                }
            }
        }
    }

    /// Processes pending conversion items sequentially because the transcoder already saturates
    /// available CPU cores.
    pub(super) async fn pass(&self) -> Outcome {
        let mut outcome = Outcome::Done;
        for job in self.jobs() {
            match self.work(&job).await {
                Ok(Outcome::Done) => {
                    self.change(|jobs| {
                        jobs.retain(|known| known.account != job.account || known.id != job.id);
                    });
                    for file in &job.files {
                        remove(&self.input(&job.account, file));
                    }
                }
                Ok(Outcome::Failed) => {}
                Ok(Outcome::Later) => outcome = Outcome::Later,
                Err(Problem::SignedOut) => {
                    // Clear credentials-dependent state and staged files, keeping job IDs to resume after re-sign-in.
                    self.change(|jobs| {
                        for known in jobs.iter_mut().filter(|known| known.account == job.account) {
                            known.claims.clear();
                            known.files.clear();
                        }
                    });
                    let inputs = self.0.inputs.join(&job.account);
                    if inputs.exists()
                        && let Err(error) = std::fs::remove_dir_all(&inputs)
                    {
                        log::warn!("could not remove {}: {error}", inputs.display());
                    }
                    outcome = Outcome::Later;
                }
                Err(Problem::Interrupted(error) | Problem::Failed(error)) => {
                    log::warn!("a conversion waits: {error}");
                    outcome = Outcome::Later;
                }
            }
        }
        outcome
    }

    pub(super) async fn work(&self, job: &Job) -> Result<Outcome, Problem> {
        let path = format!("/api/uploads/local-jobs/{}", job.id);
        let items: Vec<Item> = match self.0.backend.api(&job.account, &path, None).await? {
            (200, answer) => parse(&answer["data"]["items"])?,
            // Removed, or converted by the server.
            (404 | 409, _) => return Ok(Outcome::Done),
            (status, _) => return Err(unexpected(status)),
        };
        let mut outcome = Outcome::Done;
        for item in items {
            let claim = job.claims.get(&item.item_id);
            outcome = outcome.max(match item.status.as_str() {
                // Discard any pre-retry claim when the item returns to pending.
                "pending" => self.convert(job, &item, None).await?,
                "running" => match claim.filter(|claim| claim.is_usable()) {
                    Some(claim) => self.convert(job, &item, Some(claim.clone())).await?,
                    None => Outcome::Later,
                },
                "failed" => Outcome::Failed,
                _ => Outcome::Done,
            });
        }
        Ok(outcome)
    }

    pub(super) async fn convert(
        &self,
        job: &Job,
        item: &Item,
        claim: Option<Claim>,
    ) -> Result<Outcome, Problem> {
        let backend = &self.0.backend;
        let base = format!("/api/uploads/local-jobs/{}/items/{}", job.id, item.item_id);
        let claim = match claim {
            Some(claim) => claim,
            None => {
                let path = format!("{base}/claim");
                let claim: Claim = match backend.api(&job.account, &path, Some(json!({}))).await? {
                    (200, answer) => parse(&answer["data"])?,
                    // Another worker claimed this item first.
                    (404 | 409, _) => return Ok(Outcome::Later),
                    (status, _) => return Err(unexpected(status)),
                };
                self.set_claim(job, &item.item_id, Some(claim.clone()));
                claim
            }
        };
        let input = self.input(&job.account, &item.source_file_id);
        let result = self.transcode(&input, &claim).await?;
        let report = |path: &str, key: &str, value: Value| {
            let body = json!({ "owner": claim.owner, "fence": claim.fence, key: value });
            let path = format!("{base}/{path}");
            async move { self.report(&job.account, &path, body).await }
        };
        enum ReportOutcome {
            Done,
            Replanned,
            FailedByServer,
            Refused(String),
        }
        let reported = match result {
            Ok(result) => match report("result", "result", result).await? {
                (400 | 422, answer) => ReportOutcome::Refused(format!(
                    "The server refused the result: {}",
                    answer["error"]
                )),
                (200, answer) => match answer["data"]["outcome"].as_str() {
                    Some("replanned") => ReportOutcome::Replanned,
                    Some("failed") => ReportOutcome::FailedByServer,
                    _ => ReportOutcome::Done,
                },
                // Item was deleted or its claim is no longer held by this device.
                _ => {
                    self.set_claim(job, &item.item_id, None);
                    return Ok(Outcome::Later);
                }
            },
            Err(message) => ReportOutcome::Refused(message),
        };
        let outcome = match reported {
            ReportOutcome::Refused(message) => {
                log::warn!("could not convert {}: {message}", item.item_id);
                let message: String = message.chars().take(4_000).collect();
                report("fail", "message", message.into()).await?;
                Outcome::Failed
            }
            ReportOutcome::FailedByServer => Outcome::Failed,
            ReportOutcome::Replanned => Outcome::Later,
            ReportOutcome::Done => {
                remove(&input);
                Outcome::Done
            }
        };
        self.set_claim(job, &item.item_id, None);
        Ok(outcome)
    }

    /// Runs the transcoder for `claim`, returning its JSON result or a per-file failure message.
    pub(super) async fn transcode(
        &self,
        input: &Path,
        claim: &Claim,
    ) -> Result<Result<Value, String>, Problem> {
        let backend = &self.0.backend;
        // Download the source file only if it was not staged locally (e.g., uploaded from another device).
        if !input.is_file() {
            let Some(url) = claim.request["input"]["url"].as_str() else {
                return Ok(Err("The request names no file".into()));
            };
            if let Some(folder) = input.parent()
                && let Err(error) = std::fs::create_dir_all(folder)
            {
                return Ok(Err(error.to_string()));
            }
            let unfinished = input.with_added_extension("part");
            match backend.download(url, &unfinished).await {
                Ok(()) => {}
                Err(Problem::Failed(message)) => {
                    remove(&unfinished);
                    return Ok(Err(message));
                }
                Err(problem) => {
                    return Err(problem);
                }
            }
            if let Err(error) = std::fs::rename(&unfinished, input) {
                return Ok(Err(error.to_string()));
            }
        }
        Ok(backend.convert(input, &claim.request).await)
    }

    pub(super) async fn report(
        &self,
        account: &str,
        path: &str,
        body: Value,
    ) -> Result<(u16, Value), Problem> {
        let mut attempt = 1;
        loop {
            let answer = self.0.backend.api(account, path, Some(body.clone())).await;
            let problem = match answer {
                Ok(answer @ (200 | 400 | 404 | 409 | 422, _)) => return Ok(answer),
                Ok((status, _)) => unexpected(status),
                Err(problem) => problem,
            };
            if attempt == REPORT_ATTEMPTS || !matches!(problem, Problem::Interrupted(_)) {
                return Err(problem);
            }
            tokio::time::sleep(Duration::from_secs(1 << attempt)).await;
            attempt += 1;
        }
    }
}

fn remove(file: &Path) {
    if let Err(error) = std::fs::remove_file(file)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        log::warn!("could not remove {}: {error}", file.display());
    }
}

#[cfg(test)]
mod tests {
    use std::{
        collections::HashMap,
        time::{SystemTime, UNIX_EPOCH},
    };

    use super::*;

    const HOUR: u64 = 60 * 60 * 1_000;

    /// Mock backend with one import job and a transcoder that echoes the input file contents.
    #[derive(Default)]
    struct Fake {
        items: Mutex<BTreeMap<&'static str, &'static str>>,
        fences: Mutex<i64>,
        reports: Mutex<Vec<String>>,
        downloads: Mutex<u32>,
        answers: Mutex<HashMap<&'static str, u16>>,
        broken: Mutex<bool>,
    }

    impl Fake {
        fn new(items: &[&'static str]) -> Arc<Self> {
            let fake = Self::default();
            fake.items
                .lock()
                .unwrap()
                .extend(items.iter().map(|item| (*item, "pending")));
            Arc::new(fake)
        }

        fn set(&self, item: &'static str, status: &'static str) {
            self.items.lock().unwrap().insert(item, status);
        }
    }

    impl Backend for Arc<Fake> {
        async fn api(
            &self,
            _: &str,
            path: &str,
            body: Option<Value>,
        ) -> Result<(u16, Value), Problem> {
            let mut items = self.items.lock().unwrap();
            let parts: Vec<_> = path.split('/').collect();
            let action = parts.get(7).copied().unwrap_or("items");
            if let Some(status) = self.answers.lock().unwrap().get(action) {
                return Ok((*status, Value::Null));
            }
            if action == "items" {
                let items: Vec<_> = items
                    .iter()
                    .map(|(id, status)| {
                        json!({ "itemId": id, "sourceFileId": format!("file-{id}"), "status": status })
                    })
                    .collect();
                return Ok((200, json!({ "data": { "items": items } })));
            }
            let status = items.get_mut(parts[6]).unwrap();
            match action {
                "claim" => {
                    if *status != "pending" {
                        return Ok((409, Value::Null));
                    }
                    *status = "running";
                    let mut fence = self.fences.lock().unwrap();
                    *fence += 1;
                    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
                    Ok((
                        200,
                        json!({ "data": {
                            "owner": "local:me",
                            "fence": *fence,
                            "leaseExpiresAt": now.as_millis() as u64 + 6 * HOUR,
                            "request": { "input": { "url": "https://signed.example" } },
                        } }),
                    ))
                }
                _ => {
                    let body = body.unwrap();
                    *status = if action == "result" {
                        "succeeded"
                    } else {
                        "failed"
                    };
                    self.reports.lock().unwrap().push(format!(
                        "{} {action} {}",
                        parts[6],
                        body.get("result").unwrap_or(&body["message"])
                    ));
                    Ok((200, Value::Null))
                }
            }
        }

        async fn download(&self, _: &str, file: &Path) -> Result<(), Problem> {
            *self.downloads.lock().unwrap() += 1;
            std::fs::write(file, "downloaded").unwrap();
            Ok(())
        }

        async fn convert(&self, input: &Path, _: &Value) -> Result<Value, String> {
            if *self.broken.lock().unwrap() {
                return Err("broken".into());
            }
            Ok(std::fs::read_to_string(input).unwrap().into())
        }
    }

    struct Device(PathBuf);

    impl Device {
        fn new() -> Self {
            let data = std::env::temp_dir().join(oauth2::CsrfToken::new_random().secret());
            std::fs::create_dir(&data).unwrap();
            Self(data)
        }

        fn open(&self, server: &Arc<Fake>) -> Conversions<Arc<Fake>> {
            Conversions::open(&self.0, server.clone()).unwrap()
        }

        fn files(&self) -> Vec<String> {
            std::fs::read_dir(self.0.join("conversions/a"))
                .into_iter()
                .flatten()
                .map(|file| file.unwrap().file_name().into_string().unwrap())
                .collect()
        }
    }

    impl Drop for Device {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn hand_over(conversions: &Conversions<Arc<Fake>>, file: &str, text: &str) {
        let (first, rest) = text.split_at(1);
        for (offset, bytes) in [(0, first), (1, rest)] {
            let piece = Piece {
                account: "a".into(),
                file: file.into(),
                offset,
                size: text.len() as u64,
            };
            conversions.receive(&piece, bytes.as_bytes()).unwrap();
        }
    }

    fn block_on(test: impl Future<Output = ()>) {
        tauri::async_runtime::block_on(test);
    }

    #[test]
    fn converts_what_was_handed_over_without_downloading_it() {
        block_on(async {
            let (device, server) = (Device::new(), Fake::new(&["1", "2"]));
            let conversions = device.open(&server);
            hand_over(&conversions, "file-1", "one");
            hand_over(&conversions, "file-2", "two");
            conversions.add("a", "job", vec!["file-1".into(), "file-2".into()]);
            assert_eq!(conversions.pass().await, Outcome::Done);
            assert_eq!(
                *server.reports.lock().unwrap(),
                ["1 result \"one\"", "2 result \"two\""]
            );
            assert_eq!(*server.downloads.lock().unwrap(), 0);
            assert!(conversions.jobs().is_empty());
            assert!(device.files().is_empty());
        });
    }

    #[test]
    fn goes_on_with_its_claim_after_a_restart() {
        block_on(async {
            let (device, server) = (Device::new(), Fake::new(&["1"]));
            let conversions = device.open(&server);
            hand_over(&conversions, "file-1", "one");
            conversions.add("a", "job", vec!["file-1".into()]);
            // The result cannot be reported, and the server still holds the item for this app.
            server.answers.lock().unwrap().insert("result", 401);
            let job = conversions.jobs().remove(0);
            assert!(matches!(
                conversions.work(&job).await,
                Err(Problem::SignedOut)
            ));
            server.answers.lock().unwrap().clear();

            let conversions = device.open(&server);
            assert_eq!(conversions.pass().await, Outcome::Done);
            assert_eq!(*server.reports.lock().unwrap(), ["1 result \"one\""]);
            assert_eq!(*server.fences.lock().unwrap(), 1);
            assert_eq!(*server.downloads.lock().unwrap(), 0);
        });
    }

    #[test]
    fn keeps_the_original_of_a_failed_item_for_a_retry() {
        block_on(async {
            let (device, server) = (Device::new(), Fake::new(&["1"]));
            let conversions = device.open(&server);
            hand_over(&conversions, "file-1", "one");
            conversions.add("a", "job", vec!["file-1".into()]);
            *server.broken.lock().unwrap() = true;
            conversions.pass().await;
            assert_eq!(*server.reports.lock().unwrap(), ["1 fail \"broken\""]);
            assert_eq!(device.files(), ["file-1"]);

            *server.broken.lock().unwrap() = false;
            server.set("1", "pending");
            conversions.add("a", "job", Vec::new());
            assert_eq!(conversions.pass().await, Outcome::Done);
            assert_eq!(*server.downloads.lock().unwrap(), 0);
            assert!(device.files().is_empty());
        });
    }

    #[test]
    fn lets_go_of_removed_imports_and_of_accounts_that_signed_out() {
        block_on(async {
            let (device, server) = (Device::new(), Fake::new(&["1"]));
            let conversions = device.open(&server);
            hand_over(&conversions, "file-1", "one");
            conversions.add("a", "job", vec!["file-1".into()]);
            server.answers.lock().unwrap().insert("items", 401);
            assert_eq!(conversions.pass().await, Outcome::Later);
            assert!(device.files().is_empty());
            assert_eq!(conversions.jobs().len(), 1);

            server.answers.lock().unwrap().insert("items", 404);
            assert_eq!(conversions.pass().await, Outcome::Done);
            assert!(conversions.jobs().is_empty());
        });
    }

    #[test]
    fn leaves_an_item_that_another_computer_converts() {
        block_on(async {
            let (device, server) = (Device::new(), Fake::new(&["1"]));
            let conversions = device.open(&server);
            server.set("1", "running");
            conversions.add("a", "job", Vec::new());
            assert_eq!(conversions.pass().await, Outcome::Later);
            assert!(server.reports.lock().unwrap().is_empty());
            server.set("1", "succeeded");
            assert_eq!(conversions.pass().await, Outcome::Done);
        });
    }

    #[test]
    fn refuses_an_original_with_a_gap() {
        let (device, server) = (Device::new(), Fake::new(&[]));
        let conversions = device.open(&server);
        let piece = Piece {
            account: "a".into(),
            file: "file".into(),
            offset: 4,
            size: 8,
        };
        assert!(conversions.receive(&piece, b"late").is_err());
    }
}
