//! Converts imports on this computer instead of on the server, with the transcoder that ships
//! next to the app. The server plans each item and checks its result, and the transcoder uploads
//! what it makes; this runs it and reports. The pages hand over the originals as they upload
//! them, so that nothing is downloaded again. Those and what is to be done are kept on disk until
//! an import is finished, and it goes on when the app starts again.

use std::{
    collections::{BTreeMap, BTreeSet},
    future::Future,
    io::{Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;
use tokio::{io::AsyncWriteExt, sync::Notify};

use crate::auth::{AuthError, accounts::Accounts};

const BINARY: &str = "streamist-transcoder.exe";
const RECORD: &str = "conversions.json";

/// How long work that could not go on waits, longer each time.
const RETRY_DELAYS: [u64; 4] = [30, 60, 120, 300];

/// A result took long to make, so reporting it is tried again before the work is done over.
const REPORT_ATTEMPTS: u32 = 5;

/// A claim that ends sooner is not worth starting on.
const LEAST_LEASE: Duration = Duration::from_secs(5 * 60);

/// Originals whose import was never committed go after this long.
const ABANDONED_AFTER: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// A connection that brings nothing for this long is taken for lost.
const STALL_TIMEOUT: Duration = Duration::from_secs(60);

/// An import of `account` to convert here.
#[derive(Clone, Debug, Deserialize, Serialize)]
struct Job {
    account: String,
    id: String,
    /// The items begun here. The server gives an item to nobody else for hours, so a restarted
    /// app must go on with the claim it had.
    #[serde(default)]
    claims: BTreeMap<String, Claim>,
    /// The source files whose originals are kept for it.
    #[serde(default)]
    files: BTreeSet<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Claim {
    owner: String,
    fence: i64,
    /// In milliseconds since 1970.
    lease_expires_at: u64,
    /// What the transcoder is to do, with signed URLs that last as long as the claim.
    request: Value,
}

impl Claim {
    fn is_usable(&self) -> bool {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        Duration::from_millis(self.lease_expires_at) > now + LEAST_LEASE
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    item_id: String,
    source_file_id: String,
    status: String,
}

/// Why work did not finish.
#[derive(Debug)]
pub enum Problem {
    /// The server cannot be asked now.
    Interrupted(String),
    /// The account is not signed in here.
    SignedOut,
    /// Trying again would not help.
    Failed(String),
}

/// What the conversions need from the server and the system.
pub trait Backend: Send + Sync + 'static {
    /// Asks the API as `account`, with a POST where there is a body.
    fn api(
        &self,
        account: &str,
        path: &str,
        body: Option<Value>,
    ) -> impl Future<Output = Result<(u16, Value), Problem>> + Send;

    fn download(&self, url: &str, file: &Path) -> impl Future<Output = Result<(), Problem>> + Send;

    fn convert(
        &self,
        input: &Path,
        request: &Value,
    ) -> impl Future<Output = Result<Value, String>> + Send;
}

struct Inner<B> {
    record: PathBuf,
    /// The originals, in a folder for each account.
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
enum Outcome {
    Done,
    /// Something failed, which may be tried again with what is kept of it.
    Failed,
    /// Something remains to be done later.
    Later,
}

impl<B: Backend> Conversions<B> {
    fn open(data: &Path, backend: B) -> std::io::Result<Self> {
        let record = data.join(RECORD);
        let jobs = match std::fs::read(&record) {
            Ok(jobs) => serde_json::from_slice(&jobs).unwrap_or_else(|error| {
                eprintln!("could not read {RECORD}: {error}");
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

    fn jobs(&self) -> Vec<Job> {
        self.0.jobs.lock().expect("no change panics").clone()
    }

    fn change(&self, change: impl FnOnce(&mut Vec<Job>)) {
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
            eprintln!("could not record the conversions: {error}");
        }
    }

    fn set_claim(&self, job: &Job, item: &str, claim: Option<Claim>) {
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

    fn input(&self, account: &str, file: &str) -> PathBuf {
        self.0.inputs.join(account).join(file)
    }

    /// Takes a piece of an original that a page uploads; the last one completes it.
    fn receive(&self, piece: &Piece, bytes: &[u8]) -> std::io::Result<()> {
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

    fn remove_unneeded_inputs(&self) {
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

    /// Takes on the import `id`, of which `files` were handed over. One that the server converts
    /// itself is let go again.
    fn add(&self, account: &str, id: &str, files: Vec<String>) {
        self.change(|jobs| {
            let known = jobs
                .iter_mut()
                .find(|job| job.account == account && job.id == id);
            match known {
                Some(job) => job.files.extend(files),
                None => jobs.push(Job {
                    account: account.to_owned(),
                    id: id.to_owned(),
                    claims: BTreeMap::new(),
                    files: files.into_iter().collect(),
                }),
            }
        });
        self.0.wake.notify_one();
    }

    async fn run(self) {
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
                        () = self.0.wake.notified() => failures = 0,
                        () = tokio::time::sleep(Duration::from_secs(delay)) => {}
                    }
                }
            }
        }
    }

    /// Converts what every import waits for, one item after another: the transcoder uses all
    /// processors itself.
    async fn pass(&self) -> Outcome {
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
                    // Nothing of the account stays, except which imports go on once it is back.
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
                        eprintln!("could not remove {}: {error}", inputs.display());
                    }
                    outcome = Outcome::Later;
                }
                Err(Problem::Interrupted(error) | Problem::Failed(error)) => {
                    eprintln!("a conversion waits: {error}");
                    outcome = Outcome::Later;
                }
            }
        }
        outcome
    }

    async fn work(&self, job: &Job) -> Result<Outcome, Problem> {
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
                // A claim from before the item was retried is worth nothing.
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

    async fn convert(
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
                    // Another computer was faster.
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
        let refused = match result {
            Ok(result) => match report("result", "result", result).await? {
                (400 | 422, answer) => Some(format!(
                    "The server refused the result: {}",
                    answer["error"]
                )),
                (200, _) => None,
                // The item was removed, or is no longer this app's to finish.
                _ => {
                    self.set_claim(job, &item.item_id, None);
                    return Ok(Outcome::Later);
                }
            },
            Err(message) => Some(message),
        };
        let outcome = match refused {
            Some(message) => {
                eprintln!("could not convert {}: {message}", item.item_id);
                let message: String = message.chars().take(4_000).collect();
                report("fail", "message", message.into()).await?;
                Outcome::Failed
            }
            None => {
                remove(&input);
                Outcome::Done
            }
        };
        self.set_claim(job, &item.item_id, None);
        Ok(outcome)
    }

    /// The transcoder's result, or why this file cannot be converted.
    async fn transcode(
        &self,
        input: &Path,
        claim: &Claim,
    ) -> Result<Result<Value, String>, Problem> {
        let backend = &self.0.backend;
        // Only if it was not handed over, as by another computer, or was lost since.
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
                Err(problem) => return Err(problem),
            }
            if let Err(error) = std::fs::rename(&unfinished, input) {
                return Ok(Err(error.to_string()));
            }
        }
        Ok(backend.convert(input, &claim.request).await)
    }

    async fn report(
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
        eprintln!("could not remove {}: {error}", file.display());
    }
}

/// Where a piece of an original belongs.
struct Piece {
    account: String,
    file: String,
    offset: u64,
    size: u64,
}

fn parse<T: serde::de::DeserializeOwned>(value: &Value) -> Result<T, Problem> {
    T::deserialize(value).map_err(|error| Problem::Interrupted(error.to_string()))
}

fn unexpected(status: u16) -> Problem {
    if status == 401 {
        Problem::SignedOut
    } else {
        Problem::Interrupted(format!("the server answered with status {status}"))
    }
}

/// The transcoder that ships with the app, and the accounts it works for.
pub struct Transcoder {
    accounts: Accounts,
    client: reqwest::Client,
    binary: PathBuf,
    leash: Leash,
}

/// The transcoder next to the app; a development build also finds one built with `--release`.
fn locate() -> Option<PathBuf> {
    let app = std::env::current_exe().ok()?;
    let beside = app.parent()?;
    let built = cfg!(debug_assertions).then(|| beside.with_file_name("release"));
    [Some(beside.to_owned()), built]
        .into_iter()
        .flatten()
        .map(|directory| directory.join(BINARY))
        .find(|binary| binary.is_file())
}

impl Backend for Transcoder {
    async fn api(
        &self,
        account: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<(u16, Value), Problem> {
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(
            reqwest::header::CONTENT_TYPE,
            reqwest::header::HeaderValue::from_static("application/json"),
        );
        let method = if body.is_some() {
            reqwest::Method::POST
        } else {
            reqwest::Method::GET
        };
        let answer = async {
            let body = body.map(|body| body.to_string().into_bytes());
            self.accounts
                .session(account)?
                .api_response(&method, path, &headers, body.unwrap_or_default(), None)
                .await
        }
        .await;
        match answer {
            Ok((status, _, body)) => Ok((
                status.as_u16(),
                serde_json::from_slice(&body).unwrap_or_default(),
            )),
            Err(AuthError::Cancelled) => Err(Problem::SignedOut),
            Err(error) => Err(Problem::Interrupted(error.to_string())),
        }
    }

    async fn download(&self, url: &str, file: &Path) -> Result<(), Problem> {
        let network = |error: reqwest::Error| {
            // The URL in the message is signed.
            Problem::Interrupted(error.without_url().to_string())
        };
        let stalled = |_| Problem::Interrupted("the download stalled".into());
        let disk = |error: std::io::Error| Problem::Failed(error.to_string());
        let mut response = tokio::time::timeout(STALL_TIMEOUT, self.client.get(url).send())
            .await
            .map_err(stalled)?
            .map_err(network)?
            .error_for_status()
            .map_err(network)?;
        let mut output = tokio::fs::File::create(file).await.map_err(disk)?;
        while let Some(chunk) = tokio::time::timeout(STALL_TIMEOUT, response.chunk())
            .await
            .map_err(stalled)?
            .map_err(network)?
        {
            output.write_all(&chunk).await.map_err(disk)?;
        }
        output.sync_all().await.map_err(disk)
    }

    async fn convert(&self, input: &Path, request: &Value) -> Result<Value, String> {
        use windows::Win32::System::Threading::{BELOW_NORMAL_PRIORITY_CLASS, CREATE_NO_WINDOW};

        let text = |error: std::io::Error| error.to_string();
        let mut child = tokio::process::Command::new(&self.binary)
            .arg("local")
            .arg(input)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW.0 | BELOW_NORMAL_PRIORITY_CLASS.0)
            .kill_on_drop(true)
            .spawn()
            .map_err(text)?;
        self.leash.hold(&child);
        let mut stdin = child.stdin.take().expect("the input is piped");
        stdin
            .write_all(request.to_string().as_bytes())
            .await
            .map_err(text)?;
        drop(stdin);
        let output = child.wait_with_output().await.map_err(text)?;
        if output.status.success() {
            return serde_json::from_slice(&output.stdout).map_err(|error| error.to_string());
        }
        let errors = String::from_utf8_lossy(&output.stderr);
        Err(match errors.trim().lines().last() {
            Some(error) => error.to_owned(),
            None => format!("The transcoder stopped: {}", output.status),
        })
    }
}

/// Ends the transcoder with the app, however the app ends.
struct Leash(Option<windows::Win32::Foundation::HANDLE>);

// A handle to a job object may be used from any thread.
unsafe impl Send for Leash {}
unsafe impl Sync for Leash {}

impl Leash {
    fn new() -> Self {
        use windows::Win32::System::JobObjects::{
            CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        };

        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: the job is a new handle that is never closed, and the limits outlive the call.
        let job = unsafe {
            CreateJobObjectW(None, None).and_then(|job| {
                SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    (&raw const limits).cast(),
                    size_of_val(&limits).try_into().expect("the size is small"),
                )?;
                Ok(job)
            })
        };
        Self(
            job.inspect_err(|error| eprintln!("the transcoder may outlive the app: {error}"))
                .ok(),
        )
    }

    fn hold(&self, child: &tokio::process::Child) {
        use windows::Win32::{Foundation::HANDLE, System::JobObjects::AssignProcessToJobObject};

        if let (Some(job), Some(process)) = (self.0, child.raw_handle()) {
            // SAFETY: `child` keeps its process handle open during the call.
            if let Err(error) = unsafe { AssignProcessToJobObject(job, HANDLE(process)) } {
                eprintln!("the transcoder may outlive the app: {error}");
            }
        }
    }
}

/// Begins to convert what waits, where the transcoder is there to do it.
pub fn start(data: &Path, accounts: Accounts) -> std::io::Result<Option<Conversions>> {
    let Some(binary) = locate() else {
        return Ok(None);
    };
    let conversions = Conversions::open(
        data,
        Transcoder {
            accounts,
            client: reqwest::Client::new(),
            binary,
            leash: Leash::new(),
        },
    )?;
    tauri::async_runtime::spawn(conversions.clone().run());
    Ok(Some(conversions))
}

#[tauri::command]
pub fn conversion_available(conversions: State<'_, Option<Conversions>>) -> bool {
    conversions.is_some()
}

/// Such a name becomes part of a path.
fn safe_id(id: &str) -> Result<(), AuthError> {
    if !id.is_empty()
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        Ok(())
    } else {
        Err(AuthError::InvalidResponse("Invalid ID".into()))
    }
}

/// Takes a piece of an original as the body, and where it belongs in the headers.
#[tauri::command]
pub async fn conversion_receive(
    conversions: State<'_, Option<Conversions>>,
    accounts: State<'_, Accounts>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), AuthError> {
    let invalid = || AuthError::InvalidResponse("Invalid piece".into());
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .ok_or_else(invalid)
    };
    let piece = Piece {
        account: header("x-account")?.to_owned(),
        file: header("x-file")?.to_owned(),
        offset: header("x-offset")?.parse().map_err(|_| invalid())?,
        size: header("x-size")?.parse().map_err(|_| invalid())?,
    };
    accounts.session(&piece.account)?;
    safe_id(&piece.file)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(invalid());
    };
    let Some(conversions) = conversions.inner().clone() else {
        return Ok(());
    };
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || conversions.receive(&piece, &bytes))
        .await
        .map_err(|error| AuthError::InvalidResponse(error.to_string()))?
        .map_err(|error| AuthError::InvalidResponse(error.to_string()))
}

/// Converts the import `job` here, as it was committed or retried to be. `files` are the source
/// files whose originals were handed over for it.
#[tauri::command]
pub fn conversion_start(
    conversions: State<'_, Option<Conversions>>,
    accounts: State<'_, Accounts>,
    account: String,
    job: String,
    files: Vec<String>,
) -> Result<(), AuthError> {
    accounts.session(&account)?;
    safe_id(&job)?;
    files.iter().try_for_each(|file| safe_id(file))?;
    if let Some(conversions) = conversions.inner() {
        conversions.add(&account, &job, files);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    const HOUR: u64 = 60 * 60 * 1_000;

    /// A server with one import, and a transcoder that repeats what it reads.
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
        assert!(safe_id("../file").is_err());
    }
}
