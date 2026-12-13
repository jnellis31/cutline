// Only this process chooses the endpoint, verifies the signed release and
// launches an installer. A Studio session may ask for a check, nothing more.
use crate::Engine;
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering::SeqCst},
        mpsc, Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{
    utils::{config::BundleType, platform::bundle_type},
    AppHandle, Manager,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::{Error, UpdaterExt};

const BUSY: &str = "Finish the recording, export, or file transfer before updating Cutline. You can check again when it finishes.";
const CHECK_FAILED: &str = "Cutline could not check for updates. Check your internet connection and try again. You can keep working in this version.";
const INVALID: &str = "Cutline could not verify this update. Nothing was installed.";

#[derive(Default)]
pub struct Updates {
    checking: AtomicBool,
    pub installing: AtomicBool,
    serial: AtomicU32,
    pending: Mutex<Option<(u32, mpsc::Sender<bool>)>>,
}

impl Updates {
    pub fn ready(&self, id: u32, value: bool) {
        let mut pending = self.pending.lock().unwrap();
        if let Some((_, reply)) = pending.take_if(|(key, _)| *key == id) {
            let _ = reply.send(value);
        }
    }
    fn reserve(&self, engine: &Engine) -> Option<u32> {
        // Keep writes available during download. Only the engine can
        // atomically check for new work and briefly block new recordings.
        self.installing.store(true, SeqCst);
        let id = self.serial.fetch_add(1, SeqCst) + 1;
        let (tx, rx) = mpsc::channel();
        self.pending.lock().unwrap().replace((id, tx));
        if !engine.stopping.load(SeqCst)
            && !engine.prompting.load(SeqCst)
            && engine.installation("reserve", id)
            && rx.recv_timeout(Duration::from_secs(5)) == Ok(true)
        {
            Some(id)
        } else {
            self.pending.lock().unwrap().take();
            self.release(engine, id);
            None
        }
    }
    fn release(&self, engine: &Engine, id: u32) {
        engine.installation("release", id);
        self.installing.store(false, SeqCst);
    }
}

fn package(arch: &str, bundle: Option<BundleType>) -> Option<&'static str> {
    match (arch, bundle?) {
        ("aarch64", BundleType::App) => Some("Cutline-macOS-arm64.app.tar.gz"),
        ("x86_64", BundleType::App) => Some("Cutline-macOS-x64.app.tar.gz"),
        ("x86_64", BundleType::Nsis) => Some("Cutline-windows-x64-setup.exe"),
        ("aarch64", BundleType::Deb) => Some("Cutline-linux-arm64.deb"),
        ("x86_64", BundleType::Deb) => Some("Cutline-linux-x64.deb"),
        ("aarch64", BundleType::Rpm) => Some("Cutline-linux-arm64.rpm"),
        ("x86_64", BundleType::Rpm) => Some("Cutline-linux-x64.rpm"),
        _ => None,
    }
}
fn official(url: &str, version: &str, file: &str) -> bool {
    // The updater has already parsed the version as semver. Only ship
    // stable releases here and never follow an arbitrary manifest URL.
    version.bytes().all(|c| c.is_ascii_digit() || c == b'.')
        && url
            == format!("https://github.com/jnellis31/cutline/releases/download/v{version}/{file}")
}

fn progress(app: &AppHandle, message: &str) {
    let text = serde_json::Value::String(message.into());
    let script =
        format!("window.dispatchEvent(new CustomEvent('cutline-update',{{detail:{text}}}))");
    for window in app.webview_windows().values() {
        let _ = window.eval(&script);
    }
}

pub fn check(app: &AppHandle) {
    let Some(engine) = app.try_state::<Engine>() else {
        return;
    };
    if engine.stopping.load(SeqCst) || engine.updates.checking.swap(true, SeqCst) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        let engine = app.state::<Engine>();
        let result = run(&app, &engine);
        if !engine.stopping.load(SeqCst) {
            progress(&app, "");
            if let Err(message) = result {
                crate::alert(&app, message.into());
            }
        }
        engine.updates.checking.store(false, SeqCst);
    });
}

fn run(app: &AppHandle, engine: &Engine) -> Result<(), &'static str> {
    progress(app, "Checking for updates…");
    let builder = app
        .updater_builder()
        .configure_client(|client| client.https_only(true))
        .timeout(Duration::from_secs(20));
    #[cfg(windows)]
    let builder = {
        let handle = app.clone();
        builder.on_before_exit(move || {
            handle.state::<Engine>().stop();
            handle.cleanup_before_exit();
        })
    };
    let updater = builder.build().map_err(|_| CHECK_FAILED)?;
    let candidate = tauri::async_runtime::block_on(updater.check()).map_err(|e| match e {
        Error::TargetsNotFound(_) => {
            "This update has no installer for your computer. Check the Cutline release downloads."
        }
        _ => CHECK_FAILED,
    })?;
    if engine.stopping.load(SeqCst) {
        return Ok(());
    }
    progress(app, "");
    let Some(mut update) = candidate else {
        app.dialog()
            .message(format!(
                "Cutline {} is up to date.",
                app.package_info().version
            ))
            .title("Software Update")
            .blocking_show();
        return Ok(());
    };
    let file = package(std::env::consts::ARCH, bundle_type())
        .ok_or("Use an installed desktop copy of Cutline to update.")?;
    if !official(update.download_url.as_str(), &update.version, file) {
        return Err(INVALID);
    }
    if engine.busy.load(SeqCst) {
        return Err(BUSY);
    }
    let question = format!(
        "Cutline {} is available. You’re using {}.\n\nCutline will download and verify the update, then restart. Save any drafts first. Your projects and preferences stay on this computer.",
        update.version, update.current_version);
    if !app
        .dialog()
        .message(question)
        .title("Software Update")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Update and Restart".into(),
            "Later".into(),
        ))
        .blocking_show()
        || engine.stopping.load(SeqCst)
    {
        return Ok(());
    }
    if engine.busy.load(SeqCst) {
        return Err(BUSY);
    }
    progress(app, "Downloading Cutline…");
    let mut received = 0u64;
    let mut last = 0;
    update.timeout = Some(Duration::from_secs(20 * 60));
    let bytes = tauri::async_runtime::block_on(update.download(|size,total|{
        received += size as u64;
        if let Some(total) = total.filter(|n| *n>0) {
            let percent = (received*100/total).min(100);
            if percent >= last+2 {
                last = percent;
                progress(app, &format!("Downloading Cutline… {percent}%"));
            }
        }
    }, || progress(app,"Verifying update…"))).map_err(|e| match e {
        Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) | Error::SignedVersionMismatch { .. } | Error::MissingSignedVersion => INVALID,
        _ => "The update download failed. Check your connection and try again. Nothing was installed.",
    })?;
    // The downloaded package signature binds its version. The plugin
    // checks it once more inside install before modifying the installation.
    let id = engine.updates.reserve(engine).ok_or(BUSY)?;
    progress(app, "Installing update… Cutline will restart.");
    if update.install(bytes).is_err() {
        engine.updates.release(engine, id);
        #[cfg(windows)]
        if engine.stopping.load(SeqCst) {
            app.dialog()
                .message("The Windows installer could not start. Cutline will reopen.")
                .title("Software Update")
                .blocking_show();
            app.request_restart();
        }
        return Err("Cutline could not install the update. Check available disk space and installation permissions, then try again.");
    }
    engine.stop();
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};

    fn application(version: &str) -> tauri::App<MockRuntime> {
        let mut context = mock_context(noop_assets());
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config["plugins"]["updater"]["requireSignedVersion"], true);
        context.config_mut().plugins = serde_json::from_value(config["plugins"].clone()).unwrap();
        context.package_info_mut().version = version.parse().unwrap();
        mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap()
    }

    #[test]
    fn a_late_reply_cannot_unlock_another_attempt() {
        let state = Updates::default();
        let (tx, rx) = mpsc::channel();
        state.pending.lock().unwrap().replace((10, tx));
        state.ready(9, true);
        assert!(rx.try_recv().is_err());
        state.ready(10, false);
        assert!(!rx.recv().unwrap());
    }

    #[test]
    fn only_the_expected_release_and_installer_are_allowed() {
        let file = package("aarch64", Some(BundleType::App)).unwrap();
        let arm = "https://github.com/jnellis31/cutline/releases/download/v2.0.0/Cutline-macOS-arm64.app.tar.gz";
        assert!(official(arm, "2.0.0", file));
        assert!(!official(arm, "2.0.1", file));
        assert!(!official(
            arm,
            "2.0.0",
            package("x86_64", Some(BundleType::App)).unwrap()
        ));
        assert!(!official(
            &arm.replace("github.com", "github.com.example.com"),
            "2.0.0",
            file
        ));
        assert!(!official(&format!("{arm}?other=1"), "2.0.0", file));
        assert!(!official(
            &arm.replace("2.0.0", "2.0.0-beta"),
            "2.0.0-beta",
            file
        ));
        assert!(package("x86_64", None).is_none());
    }

    #[test]
    fn plugin_rejects_downgrades_and_unverified_packages() {
        let app = application("2.0.0");
        let updater = app
            .updater_builder()
            .target("darwin-aarch64-app")
            .build()
            .unwrap();
        let manifest = |version: &str| {
            json!({"version":version,"platforms":{"darwin-aarch64-app":{
            "url":"https://github.com/jnellis31/cutline/releases/download/v3.0.0/Cutline-macOS-arm64.app.tar.gz","signature":"invalid"}}})
        };
        for version in ["1.0.0", "2.0.0"] {
            assert!(updater.restore_update(manifest(version)).unwrap().is_none());
        }
        let update = updater.restore_update(manifest("3.0.0")).unwrap().unwrap();
        assert!(update.verify(b"changed").is_err());
    }

    #[test]
    #[ignore = "Requires the signed release directory in CUTLINE_UPDATE_DIR"]
    fn verify_staged_updates() {
        let path = std::path::PathBuf::from(std::env::var_os("CUTLINE_UPDATE_DIR").unwrap());
        let feed: serde_json::Value =
            serde_json::from_slice(&std::fs::read(path.join("latest.json")).unwrap()).unwrap();
        assert_eq!(feed["version"], env!("CARGO_PKG_VERSION"));
        let app = application("0.1.0");
        for (target, arch, kind) in [
            ("darwin-aarch64-app", "aarch64", BundleType::App),
            ("darwin-x86_64-app", "x86_64", BundleType::App),
            ("windows-x86_64-nsis", "x86_64", BundleType::Nsis),
            ("linux-aarch64-deb", "aarch64", BundleType::Deb),
            ("linux-x86_64-deb", "x86_64", BundleType::Deb),
            ("linux-aarch64-rpm", "aarch64", BundleType::Rpm),
            ("linux-x86_64-rpm", "x86_64", BundleType::Rpm),
        ] {
            let file = package(arch, Some(kind)).unwrap();
            let updater = app.updater_builder().target(target).build().unwrap();
            let update = updater.restore_update(feed.clone()).unwrap().unwrap();
            assert!(official(
                update.download_url.as_str(),
                &update.version,
                file
            ));
            let mut bytes = std::fs::read(path.join(file)).unwrap();
            update.verify(&bytes).unwrap();
            let mut replay = feed.clone();
            replay["version"] = json!("99.0.0");
            let wrong = updater.restore_update(replay).unwrap().unwrap();
            assert!(matches!(
                wrong.verify(&bytes),
                Err(Error::SignedVersionMismatch { .. })
            ));
            bytes[0] ^= 1;
            assert!(update.verify(&bytes).is_err());
        }
    }
}
