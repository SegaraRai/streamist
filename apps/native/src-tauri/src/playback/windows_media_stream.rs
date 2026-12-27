#![cfg(target_os = "windows")]

use std::{slice, sync::Mutex, time::Duration};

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

use crate::media_store::{MediaReader, Read};

/// Poll timeout per `MediaReader::read_at` iteration while waiting for network bytes.
const WAIT: Duration = Duration::from_secs(5);

const E_NOTIMPL: HRESULT = HRESULT(0x80004001u32 as i32);
const E_FAIL: HRESULT = HRESULT(0x80004005u32 as i32);

/// WinRT `IRandomAccessStream` adapter backed by `MediaReader`. Reads block until all requested
/// bytes arrive (or EOF/close) so Windows MediaPlayer stays responsive while buffering and can
/// switch tracks cleanly. Returning a short read (e.g., less than the initial 256 KiB probe)
/// causes Windows MediaPlayer to treat it as EOF and abort playback.
#[implement(IRandomAccessStream, IInputStream, IOutputStream, IClosable)]
pub struct MediaStream {
    reader: MediaReader,
    size: u64,
    position: Mutex<u64>,
}

impl MediaStream {
    pub fn open(reader: MediaReader, size: u64) -> IRandomAccessStream {
        Self::at(reader, size, 0)
    }

    fn at(reader: MediaReader, size: u64, position: u64) -> IRandomAccessStream {
        ComObject::new(Self {
            reader,
            size,
            position: Mutex::new(position),
        })
        .to_interface()
    }

    fn unsupported<T>() -> Result<T> {
        Err(Error::new(E_NOTIMPL, "The media stream is read-only"))
    }
}

impl IClosable_Impl for MediaStream_Impl {
    fn Close(&self) -> Result<()> {
        Ok(())
    }
}

impl IInputStream_Impl for MediaStream_Impl {
    fn ReadAsync(
        &self,
        buffer: Ref<IBuffer>,
        count: u32,
        _options: InputStreamOptions,
    ) -> Result<IAsyncOperationWithProgress<IBuffer, u32>> {
        let buffer = buffer.ok()?.clone();
        let buffer_raw = buffer.into_raw() as usize;
        let reader = self.reader.clone();
        let size = self.size;
        let start = {
            let mut position = self
                .position
                .lock()
                .map_err(|_| Error::new(E_FAIL, "media stream state poisoned"))?;
            let start = *position;
            *position = position.saturating_add(count as u64).min(size);
            start
        };
        Ok(IAsyncOperationWithProgress::spawn(move || {
            let buffer = unsafe { IBuffer::from_raw(buffer_raw as *mut _) };
            let count = u64::from(count.min(buffer.Capacity()?)).min(size.saturating_sub(start));
            if count == 0 {
                buffer.SetLength(0)?;
                return Ok(buffer);
            }
            let destination = unsafe { buffer.cast::<IBufferByteAccess>()?.Buffer()? };
            if destination.is_null() {
                return Err(Error::new(E_FAIL, "media buffer has no storage"));
            }
            // SAFETY: the buffer has room for `count` bytes, and is ours until the read is over.
            let bytes = unsafe { slice::from_raw_parts_mut(destination, count as usize) };
            let mut length = 0;
            while length < bytes.len() {
                let offset = start + length as u64;
                match reader.read_at(offset, &mut bytes[length..], WAIT) {
                    Ok(Read::Bytes(more)) => length += more,
                    Ok(Read::End) => break,
                    Ok(Read::Waiting) => {}
                    Err(error) => return Err(Error::new(E_FAIL, error.to_string())),
                }
            }
            buffer.SetLength(length as u32)?;
            Ok(buffer)
        }))
    }
}

impl IOutputStream_Impl for MediaStream_Impl {
    fn WriteAsync(&self, _buffer: Ref<IBuffer>) -> Result<IAsyncOperationWithProgress<u32, u32>> {
        MediaStream::unsupported()
    }

    fn FlushAsync(&self) -> Result<IAsyncOperation<bool>> {
        MediaStream::unsupported()
    }
}

impl IRandomAccessStream_Impl for MediaStream_Impl {
    fn Size(&self) -> Result<u64> {
        Ok(self.size)
    }

    fn SetSize(&self, _value: u64) -> Result<()> {
        MediaStream::unsupported()
    }

    fn GetInputStreamAt(&self, position: u64) -> Result<IInputStream> {
        let stream = MediaStream::at(self.reader.clone(), self.size, position);
        stream.cast()
    }

    fn GetOutputStreamAt(
        &self,
        _position: u64,
    ) -> Result<windows::Storage::Streams::IOutputStream> {
        MediaStream::unsupported()
    }

    fn Position(&self) -> Result<u64> {
        self.position
            .lock()
            .map(|position| *position)
            .map_err(|_| Error::new(E_FAIL, "media stream state poisoned"))
    }

    fn Seek(&self, position: u64) -> Result<()> {
        let mut current = self
            .position
            .lock()
            .map_err(|_| Error::new(E_FAIL, "media stream state poisoned"))?;
        *current = position.min(self.size);
        Ok(())
    }

    fn CloneStream(&self) -> Result<IRandomAccessStream> {
        let position = self.Position()?;
        Ok(MediaStream::at(self.reader.clone(), self.size, position))
    }

    fn CanRead(&self) -> Result<bool> {
        Ok(true)
    }

    fn CanWrite(&self) -> Result<bool> {
        Ok(false)
    }
}
