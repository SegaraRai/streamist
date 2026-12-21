//! DPoP proofs (RFC 9449) backed by a non-exportable key kept in the platform's keystore.

mod algorithm;
#[cfg(target_os = "android")]
mod android;
#[cfg(any(target_os = "android", test))]
mod der;
mod key;
#[cfg(any(target_os = "windows", target_os = "android", test))]
mod proof;
#[cfg(target_os = "windows")]
mod windows;

pub use algorithm::DpopAlgorithm;
pub use key::DpopKeyRef;

pub(super) use algorithm::supported_algorithms;
pub(super) use key::{DeviceKey, blocking};
