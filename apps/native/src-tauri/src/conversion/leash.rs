/// Windows Job Object that terminates child transcoder processes when the app exits.
pub(super) struct Leash(Option<windows::Win32::Foundation::HANDLE>);

// A handle to a job object may be used from any thread.
unsafe impl Send for Leash {}
unsafe impl Sync for Leash {}

impl Leash {
    pub(super) fn new() -> Self {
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
            job.inspect_err(|error| log::warn!("the transcoder may outlive the app: {error}"))
                .ok(),
        )
    }

    pub(super) fn hold(&self, child: &tokio::process::Child) {
        use windows::Win32::{Foundation::HANDLE, System::JobObjects::AssignProcessToJobObject};

        if let (Some(job), Some(process)) = (self.0, child.raw_handle()) {
            // SAFETY: `child` keeps its process handle open during the call.
            if let Err(error) = unsafe { AssignProcessToJobObject(job, HANDLE(process)) } {
                log::warn!("the transcoder may outlive the app: {error}");
            }
        }
    }
}
