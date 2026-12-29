use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, RwLock},
};

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;

use super::{
    AuthError, AuthManager, NativeProfile,
    dpop::{DeviceKey, DpopKeyRef},
};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub origin: String,
    pub user_id: String,
    pub display_name: String,
    pub username: String,
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dpop_key: Option<DpopKeyRef>,
}

pub fn account_id(origin: &str, user_id: &str) -> String {
    use std::fmt::Write;
    let mut key = String::with_capacity(64);
    for byte in Sha256::digest(format!("{origin}\0{user_id}")) {
        write!(key, "{byte:02x}").expect("write to String");
    }
    key
}

/// Registry of accounts signed in on this device. There is no global active account: each page
/// specifies its account in the URL, and every request is scoped to that account.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Registry {
    accounts: Vec<Account>,
    /// Account opened automatically at launch.
    last_opened: Option<String>,
    /// Server URL of an in-progress sign-in, persisted across Android process restarts.
    #[serde(default)]
    pending: Option<String>,
}

fn storage(e: impl ToString) -> AuthError {
    AuthError::Credential(e.to_string())
}

/// The profile segment of a scoped path. `owner` is the account's own library.
pub const OWNER_PROFILE: &str = "owner";

pub fn parse_profile(segment: &str) -> Result<Option<String>, AuthError> {
    if segment == OWNER_PROFILE {
        return Ok(None);
    }
    if segment.is_empty()
        || segment.len() > 64
        || !segment
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
    {
        return Err(AuthError::InvalidResponse("Invalid profile id".into()));
    }
    Ok(Some(segment.to_owned()))
}

fn safe_account_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// Returns the URL path that opens an account's library for `profile`. It has no trailing slash, from
/// which the pages redirect: on Android a redirect is a blank page, which would replace the splash
/// screen while the first page is rendered.
pub fn scope_path(account: &str, profile: Option<&str>) -> String {
    format!("/a/{account}/p/{}", profile.unwrap_or(OWNER_PROFILE))
}

/// Request-scoped authentication context for a specific account and profile. Every request carries
/// its own scope rather than reading a global current account.
#[derive(Clone)]
pub struct Scope {
    pub auth: AuthManager,
    pub profile: Option<String>,
}

impl Scope {
    #[cfg(any(target_os = "android", test))]
    pub fn account(&self) -> &Account {
        self.auth
            .account
            .get()
            .expect("a scope is made only from a signed-in session")
    }

    pub async fn media_response(
        &self,
        source: &str,
        range: Option<&str>,
    ) -> Result<reqwest::Response, AuthError> {
        self.auth
            .media_response(source, range, self.profile.as_deref())
            .await
    }

    pub async fn api_response(
        &self,
        method: &reqwest::Method,
        path_and_query: &str,
        headers: &reqwest::header::HeaderMap,
        body: Vec<u8>,
    ) -> Result<(StatusCode, reqwest::header::HeaderMap, Vec<u8>), AuthError> {
        self.auth
            .api_response(
                method,
                path_and_query,
                headers,
                body,
                self.profile.as_deref(),
            )
            .await
    }
}

struct Inner {
    path: PathBuf,
    base: NativeProfile,
    registry: Registry,
    /// Lazily initialized sessions keyed by account ID.
    sessions: HashMap<String, AuthManager>,
    /// In-progress sign-in flow; not associated with any account until completed.
    login: Option<AuthManager>,
    /// Target path of an Android sign-in completed by a deep-link callback while the page was inactive.
    completed: Option<String>,
}

impl Inner {
    fn save(&mut self, registry: Registry) -> Result<(), AuthError> {
        let temp = self.path.with_extension("tmp");
        std::fs::write(&temp, serde_json::to_vec(&registry).map_err(storage)?).map_err(storage)?;
        std::fs::rename(temp, &self.path).map_err(storage)?;
        self.registry = registry;
        Ok(())
    }

    fn account(&self, id: &str) -> Result<&Account, AuthError> {
        self.registry
            .accounts
            .iter()
            .find(|account| account.id == id)
            .ok_or(AuthError::Cancelled)
    }

    fn start_path(&self) -> String {
        self.registry
            .last_opened
            .as_deref()
            .and_then(|id| self.account(id).ok())
            .map_or_else(
                || "/login".to_owned(),
                |account| scope_path(&account.id, account.profile_id.as_deref()),
            )
    }
}

#[derive(Clone)]
pub struct Accounts(Arc<RwLock<Inner>>);

impl Accounts {
    pub fn open(base: NativeProfile, dir: PathBuf) -> Result<Self, AuthError> {
        std::fs::create_dir_all(&dir).map_err(storage)?;
        let path = dir.join("accounts.json");
        let registry: Registry = match std::fs::read(&path) {
            Ok(data) => serde_json::from_slice(&data).map_err(storage)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Registry::default(),
            Err(e) => return Err(storage(e)),
        };
        Ok(Self(Arc::new(RwLock::new(Inner {
            path,
            base,
            registry,
            sessions: HashMap::new(),
            login: None,
            completed: None,
        }))))
    }

    fn read(&self) -> Result<std::sync::RwLockReadGuard<'_, Inner>, AuthError> {
        self.0.read().map_err(storage)
    }

    fn write(&self) -> Result<std::sync::RwLockWriteGuard<'_, Inner>, AuthError> {
        self.0.write().map_err(storage)
    }

    /// Returns the session for account `id`, rejecting unknown or invalid account IDs.
    pub fn session(&self, id: &str) -> Result<AuthManager, AuthError> {
        if !safe_account_id(id) {
            return Err(AuthError::Cancelled);
        }
        if let Some(session) = self.read()?.sessions.get(id) {
            return Ok(session.clone());
        }
        let mut inner = self.write()?;
        if let Some(session) = inner.sessions.get(id) {
            return Ok(session.clone());
        }
        let account = inner.account(id)?.clone();
        let profile = inner
            .base
            .for_server(&account.origin)
            .map_err(AuthError::InvalidResponse)?;
        if account.id != account_id(&profile.origin().ascii_serialization(), &account.user_id) {
            return Err(AuthError::Cancelled);
        }
        let session = AuthManager::new(profile)?;
        session
            .account
            .set(account)
            .map_err(|_| AuthError::Cancelled)?;
        inner.sessions.insert(id.to_owned(), session.clone());
        Ok(session)
    }

    /// Resolves a request's account ID and profile path segment into a `Scope`.
    pub fn scope(&self, account: &str, profile: &str) -> Result<Scope, AuthError> {
        let profile = parse_profile(profile)?;
        Ok(Scope {
            auth: self.session(account)?,
            profile,
        })
    }

    /// Returns `true` if `socket` points to the server origin of any registered account.
    pub fn serves(&self, socket: &url::Url) -> bool {
        let mut address = socket.clone();
        let scheme = if socket.scheme() == "wss" {
            "https"
        } else {
            "http"
        };
        address.set_scheme(scheme).is_ok()
            && self.read().is_ok_and(|inner| {
                let origin = address.origin();
                inner.registry.accounts.iter().any(|account| {
                    url::Url::parse(&account.origin).is_ok_and(|server| server.origin() == origin)
                })
            })
    }

    /// Returns the initial URL path to open at launch.
    pub fn start_path(&self) -> String {
        self.read()
            .map_or_else(|_| "/login".to_owned(), |inner| inner.start_path())
    }

    /// Starts a sign-in flow for `server` without affecting existing sessions.
    pub(super) fn begin(&self, server: String) -> Result<AuthManager, AuthError> {
        let mut inner = self.write()?;
        let profile = inner
            .base
            .for_server(&server)
            .map_err(AuthError::InvalidResponse)?;
        let flow = AuthManager::new(profile)?;
        let mut registry = inner.registry.clone();
        registry.pending = Some(server);
        inner.save(registry)?;
        inner.login = Some(flow.clone());
        inner.completed = None;
        Ok(flow)
    }

    /// Returns the in-progress sign-in flow, restoring it from disk after a process restart.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub(super) fn login(&self) -> Result<Option<AuthManager>, AuthError> {
        let mut inner = self.write()?;
        if let Some(flow) = &inner.login {
            return Ok(Some(flow.clone()));
        }
        let Some(server) = inner.registry.pending.clone() else {
            return Ok(None);
        };
        let profile = inner
            .base
            .for_server(&server)
            .map_err(AuthError::InvalidResponse)?;
        let flow = AuthManager::new(profile)?;
        inner.login = Some(flow.clone());
        Ok(Some(flow))
    }

    /// Registers the account from a completed sign-in flow, installs it as the active session for
    /// that account, and returns its initial URL path.
    pub(super) fn finish(&self, flow: &AuthManager) -> Result<String, AuthError> {
        let mut inner = self.write()?;
        if !inner
            .login
            .as_ref()
            .is_some_and(|login| Arc::ptr_eq(&login.state, &flow.state))
        {
            return Err(AuthError::Cancelled);
        }
        let mut account = flow.account.get().ok_or(AuthError::Cancelled)?.clone();
        let mut registry = inner.registry.clone();
        let replaced_key = if let Some(old) = registry.accounts.iter().find(|a| a.id == account.id)
        {
            account.profile_id = old.profile_id.clone();
            old.dpop_key.clone()
        } else {
            None
        };
        let next_key = account.dpop_key.clone();
        registry.accounts.retain(|a| a.id != account.id);
        registry.last_opened = Some(account.id.clone());
        registry.pending = None;
        let path = scope_path(&account.id, account.profile_id.as_deref());
        // The flow now owns the account's credential; an older session would hold a stale token.
        inner.sessions.insert(account.id.clone(), flow.clone());
        registry.accounts.push(account);
        inner.save(registry)?;
        inner.login = None;
        drop(inner);
        if let Some(old_key) = replaced_key
            && next_key.as_ref() != Some(&old_key)
        {
            DeviceKey::delete(&old_key);
        }
        Ok(path)
    }

    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub(super) fn set_completed(&self, path: String) {
        if let Ok(mut inner) = self.write() {
            inner.completed = Some(path);
        }
    }

    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub(super) fn take_completed(&self) -> Option<String> {
        self.write().ok()?.completed.take()
    }

    /// Persists `account` and `profile` as the last-opened target for the next launch.
    pub fn opened(&self, account: &str, profile: Option<String>) -> Result<String, AuthError> {
        let mut inner = self.write()?;
        inner.account(account)?;
        let mut registry = inner.registry.clone();
        let entry = registry
            .accounts
            .iter_mut()
            .find(|a| a.id == account)
            .ok_or(AuthError::Cancelled)?;
        entry.profile_id = profile.clone();
        registry.last_opened = Some(account.to_owned());
        inner.save(registry)?;
        Ok(scope_path(account, profile.as_deref()))
    }

    /// Signs `account` out and removes it from the registry without affecting other accounts.
    pub async fn logout(&self, account: &str) -> Result<(), AuthError> {
        let session = self.session(account)?;
        let dpop_key = session.account.get().and_then(|a| a.dpop_key.clone());
        session.logout().await?;
        let mut inner = self.write()?;
        inner.sessions.remove(account);
        let mut registry = inner.registry.clone();
        registry.accounts.retain(|a| a.id != account);
        if registry.last_opened.as_deref() == Some(account) {
            registry.last_opened = None;
        }
        inner.save(registry)?;
        drop(inner);
        if let Some(key_ref) = dpop_key {
            DeviceKey::delete(&key_ref);
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountList {
    accounts: Vec<Account>,
    last_opened: Option<String>,
}

#[tauri::command]
pub fn native_accounts(accounts: State<'_, Accounts>) -> Result<AccountList, AuthError> {
    let inner = accounts.read()?;
    Ok(AccountList {
        accounts: inner.registry.accounts.clone(),
        last_opened: inner.registry.last_opened.clone(),
    })
}

/// Records `account` and `profile` as the last-opened target and returns the URL path to navigate to.
#[tauri::command]
pub fn native_account_open(
    accounts: State<'_, Accounts>,
    account: String,
    profile: Option<String>,
) -> Result<String, AuthError> {
    let profile = parse_profile(profile.as_deref().unwrap_or(OWNER_PROFILE))?;
    accounts.opened(&account, profile)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn signed_in(accounts: &Accounts, origin: &str, user: &str) -> String {
        signed_in_with_key(accounts, origin, user, None)
    }

    fn signed_in_with_key(
        accounts: &Accounts,
        origin: &str,
        user: &str,
        dpop_key: Option<DpopKeyRef>,
    ) -> String {
        let login = accounts.begin(origin.into()).unwrap();
        let id = account_id(origin, user);
        login
            .account
            .set(Account {
                id: id.clone(),
                origin: origin.into(),
                user_id: user.into(),
                display_name: user.into(),
                username: user.into(),
                profile_id: None,
                dpop_key,
            })
            .ok()
            .unwrap();
        assert_eq!(accounts.finish(&login).unwrap(), scope_path(&id, None));
        id
    }

    #[test]
    fn answers_each_scope_for_its_own_account_and_profile() {
        let directory = std::env::temp_dir().join(oauth2::CsrfToken::new_random().secret());
        let accounts = Accounts::open(NativeProfile::test(), directory.clone()).unwrap();
        let a = signed_in(&accounts, "https://a.example", "alice");
        let b = signed_in(&accounts, "https://a.example", "bob");
        let c = signed_in(&accounts, "https://b.example", "alice");

        // Scopes of different accounts are usable at the same time; neither replaces the other.
        let first = accounts.scope(&a, OWNER_PROFILE).unwrap();
        let third = accounts.scope(&c, "0198f4ec-7bb9").unwrap();
        assert!(first.auth.valid_media("https://a.example/media/audio/x"));
        assert!(!first.auth.valid_media("https://b.example/media/audio/x"));
        assert!(third.auth.valid_media("https://b.example/media/audio/x"));
        assert_eq!(first.profile, None);
        assert_eq!(third.profile.as_deref(), Some("0198f4ec-7bb9"));
        assert_eq!(first.account().user_id, "alice");
        assert!(accounts.scope(&a, "../x").is_err());
        assert!(accounts.scope(&"0".repeat(64), OWNER_PROFILE).is_err());

        // A completed sign-in cannot be finished twice, and the next launch opens the last account.
        assert_eq!(
            accounts.opened(&b, Some("bob-1".into())).unwrap(),
            scope_path(&b, Some("bob-1"))
        );
        let restored = Accounts::open(NativeProfile::test(), directory.clone()).unwrap();
        assert_eq!(restored.start_path(), scope_path(&b, Some("bob-1")));
        assert_eq!(restored.read().unwrap().registry.accounts.len(), 3);
        let flow = restored.begin("https://c.example".into()).unwrap();
        assert!(restored.finish(&first.auth).is_err());
        assert!(restored.finish(&flow).is_err());
        assert_eq!(restored.start_path(), scope_path(&b, Some("bob-1")));

        std::fs::remove_file(directory.join("accounts.json")).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn partitions_users_and_hosts() {
        assert_ne!(
            account_id("https://one.example", "a"),
            account_id("https://two.example", "a")
        );
        assert_ne!(
            account_id("https://one.example", "a"),
            account_id("https://one.example", "b")
        );
    }

    #[test]
    fn isolates_dpop_keys_across_accounts_restarts_and_aborted_relogins() {
        use super::super::dpop::DpopAlgorithm;

        let directory = std::env::temp_dir().join(oauth2::CsrfToken::new_random().secret());
        let accounts = Accounts::open(NativeProfile::test(), directory.clone()).unwrap();
        let key_a = DpopKeyRef {
            name: "test.key.a".into(),
            algorithm: DpopAlgorithm::MlDsa65,
        };
        let key_b = DpopKeyRef {
            name: "test.key.b".into(),
            algorithm: DpopAlgorithm::Es256,
        };
        let a = signed_in_with_key(&accounts, "https://a.example", "alice", Some(key_a.clone()));
        let b = signed_in_with_key(&accounts, "https://b.example", "alice", Some(key_b.clone()));

        // An aborted re-login leaves the existing account's key intact.
        let _aborted = accounts.begin("https://a.example".into()).unwrap();
        assert_eq!(
            accounts
                .session(&a)
                .unwrap()
                .account
                .get()
                .unwrap()
                .dpop_key,
            Some(key_a.clone())
        );

        // Reloading from disk preserves each account's dedicated key reference.
        let restored = Accounts::open(NativeProfile::test(), directory.clone()).unwrap();
        assert_eq!(
            restored
                .session(&a)
                .unwrap()
                .account
                .get()
                .unwrap()
                .dpop_key,
            Some(key_a)
        );
        assert_eq!(
            restored
                .session(&b)
                .unwrap()
                .account
                .get()
                .unwrap()
                .dpop_key,
            Some(key_b)
        );

        // Completing a re-login replaces the account's key reference.
        let key_a2 = DpopKeyRef {
            name: "test.key.a2".into(),
            algorithm: DpopAlgorithm::Es384,
        };
        signed_in_with_key(
            &restored,
            "https://a.example",
            "alice",
            Some(key_a2.clone()),
        );
        assert_eq!(
            restored
                .session(&a)
                .unwrap()
                .account
                .get()
                .unwrap()
                .dpop_key,
            Some(key_a2)
        );

        std::fs::remove_file(directory.join("accounts.json")).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }
}
