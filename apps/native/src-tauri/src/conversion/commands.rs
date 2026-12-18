use tauri::State;

use crate::auth::{AuthError, accounts::Accounts};

use super::{Conversions, model::Piece};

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
    use super::*;

    #[test]
    fn refuses_ids_that_leave_the_folder() {
        assert!(safe_id("../file").is_err());
    }
}
