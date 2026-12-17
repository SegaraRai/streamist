#![cfg(target_os = "windows")]

use std::{
    ptr,
    sync::{Arc, Mutex},
};

use tauri::async_runtime;
use windows::{
    Foundation::{IClosable, IClosable_Impl},
    Storage::Streams::{
        IBuffer, IInputStream, IInputStream_Impl, IOutputStream, IOutputStream_Impl,
        IRandomAccessStream, IRandomAccessStream_Impl, InputStreamOptions,
    },
    Win32::System::WinRT::IBufferByteAccess,
    core::{ComObject, Error, HRESULT, Interface, Ref, Result, implement},
};
use windows_future::{IAsyncOperation, IAsyncOperationWithProgress};

use crate::auth::accounts::Scope;

const E_NOTIMPL: HRESULT = HRESULT(0x80004001u32 as i32);
const E_FAIL: HRESULT = HRESULT(0x80004005u32 as i32);

struct StreamState {
    auth: Scope,
    source: String,
    size: u64,
    position: Mutex<u64>,
}

#[implement(IRandomAccessStream, IInputStream, IOutputStream, IClosable)]
pub struct AuthenticatedMediaStream {
    state: Arc<StreamState>,
}

impl AuthenticatedMediaStream {
    pub fn open(auth: Scope, source: String, size: u64) -> Result<IRandomAccessStream> {
        let object = ComObject::new(Self {
            state: Arc::new(StreamState {
                auth,
                source,
                size,
                position: Mutex::new(0),
            }),
        });
        Ok(object.to_interface())
    }

    fn at(state: &Arc<StreamState>, position: u64) -> IRandomAccessStream {
        ComObject::new(Self {
            state: Arc::new(StreamState {
                auth: state.auth.clone(),
                source: state.source.clone(),
                size: state.size,
                position: Mutex::new(position),
            }),
        })
        .to_interface()
    }

    fn unsupported<T>() -> Result<T> {
        Err(Error::new(E_NOTIMPL, "The media stream is read-only"))
    }
}

impl IClosable_Impl for AuthenticatedMediaStream_Impl {
    fn Close(&self) -> Result<()> {
        Ok(())
    }
}

impl IInputStream_Impl for AuthenticatedMediaStream_Impl {
    fn ReadAsync(
        &self,
        buffer: Ref<IBuffer>,
        count: u32,
        _options: InputStreamOptions,
    ) -> Result<IAsyncOperationWithProgress<IBuffer, u32>> {
        let buffer = buffer.ok()?.clone();
        let buffer_raw = buffer.into_raw() as usize;
        let state = self.state.clone();
        let start = {
            let mut position = state
                .position
                .lock()
                .map_err(|_| Error::new(E_FAIL, "media stream state poisoned"))?;
            let start = *position;
            *position = position.saturating_add(count as u64).min(state.size);
            start
        };
        let end = start
            .saturating_add(count as u64)
            .min(state.size)
            .saturating_sub(1);
        Ok(IAsyncOperationWithProgress::spawn(move || {
            let buffer = unsafe { IBuffer::from_raw(buffer_raw as *mut _) };
            if start >= state.size || count == 0 {
                buffer.SetLength(0)?;
                return Ok(buffer);
            }
            let range = format!("bytes={start}-{end}");
            let response =
                async_runtime::block_on(state.auth.media_response(&state.source, Some(&range)))
                    .map_err(|error| Error::new(E_FAIL, error.to_string()))?;
            if !response.status().is_success() {
                return Err(Error::new(
                    E_FAIL,
                    format!(
                        "media range request failed with status {}",
                        response.status()
                    ),
                ));
            }
            let bytes = async_runtime::block_on(response.bytes())
                .map_err(|error| Error::new(E_FAIL, error.to_string()))?;
            let length = bytes.len().min(count as usize) as u32;
            let byte_access = buffer.cast::<IBufferByteAccess>()?;
            let destination = unsafe { byte_access.Buffer()? };
            if destination.is_null() && length != 0 {
                return Err(Error::new(E_FAIL, "media buffer has no storage"));
            }
            if length != 0 {
                unsafe {
                    ptr::copy_nonoverlapping(bytes.as_ptr(), destination, length as usize);
                }
            }
            buffer.SetLength(length)?;
            Ok(buffer)
        }))
    }
}

impl IOutputStream_Impl for AuthenticatedMediaStream_Impl {
    fn WriteAsync(&self, _buffer: Ref<IBuffer>) -> Result<IAsyncOperationWithProgress<u32, u32>> {
        AuthenticatedMediaStream::unsupported()
    }

    fn FlushAsync(&self) -> Result<IAsyncOperation<bool>> {
        AuthenticatedMediaStream::unsupported()
    }
}

impl IRandomAccessStream_Impl for AuthenticatedMediaStream_Impl {
    fn Size(&self) -> Result<u64> {
        Ok(self.state.size)
    }

    fn SetSize(&self, _value: u64) -> Result<()> {
        AuthenticatedMediaStream::unsupported()
    }

    fn GetInputStreamAt(&self, position: u64) -> Result<IInputStream> {
        let stream = AuthenticatedMediaStream::at(&self.state, position);
        stream.cast()
    }

    fn GetOutputStreamAt(
        &self,
        _position: u64,
    ) -> Result<windows::Storage::Streams::IOutputStream> {
        AuthenticatedMediaStream::unsupported()
    }

    fn Position(&self) -> Result<u64> {
        self.state
            .position
            .lock()
            .map(|position| *position)
            .map_err(|_| Error::new(E_FAIL, "media stream state poisoned"))
    }

    fn Seek(&self, position: u64) -> Result<()> {
        let mut current = self
            .state
            .position
            .lock()
            .map_err(|_| Error::new(E_FAIL, "media stream state poisoned"))?;
        *current = position.min(self.state.size);
        Ok(())
    }

    fn CloneStream(&self) -> Result<IRandomAccessStream> {
        let position = self.Position()?;
        Ok(AuthenticatedMediaStream::at(&self.state, position))
    }

    fn CanRead(&self) -> Result<bool> {
        Ok(true)
    }

    fn CanWrite(&self) -> Result<bool> {
        Ok(false)
    }
}
