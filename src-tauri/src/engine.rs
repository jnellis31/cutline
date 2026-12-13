// The executable owns one isolated process group. Only the child has stdin,
// and it leaves as soon as the parent closes its end (including a crash).
use serde::Deserialize;
use serde_json::json;
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[cfg(windows)]
mod job {
    use std::{io, os::windows::io::AsRawHandle, process::Child};
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        },
    };

    pub struct Job(isize);
    impl Job {
        pub fn attach(child: &Child) -> io::Result<Self> {
            // SAFETY: the job handle is owned here and closed exactly once by
            // Drop. The process handle stays valid throughout the assignment.
            unsafe {
                let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if h.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let job = Self(h as isize);
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                if SetInformationJobObject(
                    h,
                    JobObjectExtendedLimitInformation,
                    (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    std::mem::size_of_val(&info) as u32,
                ) == 0
                    || AssignProcessToJobObject(h, child.as_raw_handle()) == 0
                {
                    return Err(io::Error::last_os_error());
                }
                Ok(job)
            }
        }
    }
    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: this is the non-null handle created by attach.
            unsafe {
                CloseHandle(self.0 as _);
            }
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Ready { port: u16, path: String },
    Save { id: String, name: String },
    ConfirmDisplay { id: String, name: String },
    Browser { path: String },
    Recorder { path: String },
    Busy { value: bool },
    CheckUpdates,
    UpdateReady { id: u32, value: bool },
}

pub struct Engine {
    child: Mutex<Option<Child>>,
    input: Mutex<Option<ChildStdin>>,
    #[cfg(windows)]
    _job: job::Job,
    pub port: u16,
    pub busy: AtomicBool,
    pub prompting: AtomicBool,
    pub stopping: AtomicBool,
    pub updates: crate::updates::Updates,
}

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
impl Engine {
    pub fn launch(dir: &Path, data: &Path) -> Result<(Self, String, mpsc::Receiver<Event>)> {
        // Tauri canonicalizes its resources. Normal Windows drive paths work
        // with Node's ES module resolver and native addon loaders.
        #[cfg(windows)]
        let dir = dunce::simplified(dir);
        let executable = dir
            .join("runtime")
            .join(if cfg!(windows) { "node.exe" } else { "node" });
        let entry = dir.join("dist").join("desktop-main.mjs");
        if !executable.is_file() || !entry.is_file() {
            return Err("The installed engine is incomplete. Reinstall Cutline from the full desktop download. Your saved projects are kept separately.".into());
        }
        let workspace = data.join("workspaces");
        fs::create_dir_all(&workspace)?;
        let mut command = Command::new(executable);
        command
            .arg("dist/desktop-main.mjs")
            .current_dir(dir)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("CUTLINE_FFMPEG")
            .env_remove("CUTLINE_FFPROBE")
            .env("CUTLINE_WORKSPACE", &workspace)
            .env("CUTLINE_SPEECH", data.join("speech"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = command.spawn()?;
        #[cfg(windows)]
        let job = job::Job::attach(&child).inspect_err(|_| {
            let _ = child.kill();
            let _ = child.wait();
        })?;
        let input = child.stdin.take();
        let out = child.stdout.take().unwrap();
        let err = child.stderr.take().unwrap();
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(out)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if let Ok(event) = serde_json::from_str(&line) {
                    if tx.send(event).is_err() {
                        break;
                    }
                }
            }
        });
        let errors = thread::spawn(move || {
            let mut log = String::new();
            for line in BufReader::new(err)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if log.len() < 1200 {
                    log.push_str(&line);
                    log.push('\n');
                }
            }
            log
        });
        let mut engine = Self {
            child: Mutex::new(Some(child)),
            input: Mutex::new(input),
            port: 0,
            busy: AtomicBool::new(false),
            prompting: AtomicBool::new(false),
            stopping: AtomicBool::new(false),
            updates: Default::default(),
            #[cfg(windows)]
            _job: job,
        };
        match rx.recv_timeout(Duration::from_secs(30)) {
            Ok(Event::Ready { port, path }) if port > 0 && valid_ticket(&path) => {
                engine.port = port;
                Ok((engine, path, rx))
            }
            _ => {
                engine.stop();
                let detail = if errors.is_finished() {
                    errors.join().unwrap_or_default()
                } else {
                    String::new()
                };
                Err(format!("The local editing engine did not start. {detail}").into())
            }
        }
    }

    fn reply(&self, id: String, value: Option<String>) {
        if let Ok(mut guard) = self.input.lock() {
            if let Some(input) = guard.as_mut() {
                let _ = writeln!(input, "{}", json!({"id":id,"value":value}));
            }
        }
    }

    pub fn installation(&self, request: &str, id: u32) -> bool {
        self.input.lock().is_ok_and(|mut guard| {
            guard.as_mut().is_some_and(|input| {
                writeln!(input, "{}", json!({"update":request, "id":id})).is_ok()
            })
        })
    }

    pub fn stop(&self) {
        if self.stopping.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Ok(mut pipe) = self.input.lock() {
            pipe.take();
        }
        if let Some(mut child) = self.child.lock().unwrap().take() {
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                thread::sleep(Duration::from_millis(25));
            }
            #[cfg(unix)]
            {
                // SAFETY: process_group(0) made the child's pid its private
                // group id. This also stops a codec left by a render worker.
                unsafe {
                    libc::kill(-(child.id() as i32), libc::SIGKILL);
                }
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
impl Drop for Engine {
    fn drop(&mut self) {
        self.stop()
    }
}

fn valid_ticket(path: &str) -> bool {
    path.strip_prefix("/launch/")
        .is_some_and(|s| s.len() == 48 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}

pub fn url(port: u16, path: &str) -> Result<tauri::Url> {
    if !valid_ticket(path) {
        return Err("Invalid launch address".into());
    }
    Ok(format!("http://127.0.0.1:{port}{path}").parse()?)
}

pub fn listen(app: AppHandle, rx: mpsc::Receiver<Event>) {
    thread::spawn(move || {
        let engine = app.state::<Engine>();
        for event in rx {
            if engine.stopping.load(Ordering::SeqCst) {
                return;
            }
            match event {
                Event::Ready { .. } => {}
                Event::Busy { value } => engine.busy.store(value, Ordering::SeqCst),
                Event::CheckUpdates => crate::updates::check(&app),
                Event::UpdateReady { id, value } => engine.updates.ready(id, value),
                Event::Recorder { path } => {
                    if let Err(e) = crate::open_window(&app, "recorder", &path) {
                        crate::alert(&app, e.to_string());
                    }
                }
                Event::Browser { path } => {
                    if let Ok(address) = url(engine.port, &path) {
                        if let Err(e) = crate::open_system(address.as_str().as_ref()) {
                            crate::alert(&app, e.to_string());
                        }
                    }
                }
                Event::Save { id, name } => {
                    let handle = app.clone();
                    let mut dialog = app
                        .dialog()
                        .file()
                        .set_title("Save from Cutline")
                        .set_file_name(&name);
                    if let Ok(directory) = app.path().download_dir() {
                        if directory.is_dir() {
                            dialog = dialog.set_directory(directory);
                        }
                    }
                    dialog.save_file(move |file| {
                        let value = file
                            .and_then(|f| f.into_path().ok())
                            .and_then(|p| p.to_str().map(str::to_owned));
                        handle.state::<Engine>().reply(id, value);
                    });
                }
                Event::ConfirmDisplay { id, name } => {
                    let handle = app.clone();
                    app.dialog()
                        .message(name)
                        .title("Share your screen with Cutline?")
                        .buttons(MessageDialogButtons::OkCancelCustom(
                            "Share screen".into(),
                            "Cancel".into(),
                        ))
                        .show(move |yes| {
                            handle
                                .state::<Engine>()
                                .reply(id, yes.then(|| "allow".into()));
                        });
                }
            }
        }
        if !engine.stopping.load(Ordering::SeqCst) {
            engine.busy.store(false, Ordering::SeqCst);
            let handle = app.clone();
            let message = "The local editing engine stopped unexpectedly. Reopen Cutline to continue. Your saved projects are still in the project folder.";
            app.dialog()
                .message(message)
                .title("Cutline")
                .show(move |_| handle.exit(1));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_engine_tickets_can_be_opened() {
        assert_eq!(
            url(15237, &format!("/launch/{}", "a".repeat(48)))
                .unwrap()
                .host_str(),
            Some("127.0.0.1")
        );
        for path in [
            "/launch/../edit",
            "//example.org",
            "file:///path",
            "/launch/abc",
            "/edit",
        ] {
            assert!(url(15237, path).is_err());
        }
    }
}
