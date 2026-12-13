#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod engine;
mod updates;
use engine::{Engine, Result};
use std::{ffi::OsStr, path::PathBuf, sync::atomic::Ordering};
use tauri::{
    menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    webview::{NewWindowResponse, PageLoadEvent},
    AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent, Wry,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

fn open_system(target: &OsStr) -> std::io::Result<()> {
    open::that_detached(target)
}
fn alert(app: &AppHandle, message: String) {
    app.dialog()
        .message(message)
        .title("Cutline")
        .kind(MessageDialogKind::Error)
        .show(|_| {});
}
fn focus(app: &AppHandle, label: &str) -> bool {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        true
    } else {
        false
    }
}
fn local_page(url: &tauri::Url, port: u16) -> bool {
    url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(port)
        && url.username().is_empty()
        && url.password().is_none()
        && (matches!(url.path(), "/" | "/edit" | "/record") || url.path().starts_with("/launch/"))
}
// WebKitGTK has no default camera/microphone prompt. Request permission on
// its UI thread for each capture, and never grant unrelated requests.
#[cfg(target_os = "linux")]
fn media_permission(
    view: tauri::Webview,
    kind: tauri::webview::PermissionKind,
) -> tauri::webview::PermissionResponse {
    use gtk::{prelude::*, ButtonsType, DialogFlags, MessageDialog, MessageType, ResponseType};
    use tauri::webview::{PermissionKind, PermissionResponse};
    let device = match kind {
        PermissionKind::Camera => "camera",
        PermissionKind::Microphone => "microphone",
        PermissionKind::DisplayCapture => "screen",
        _ => return PermissionResponse::Default,
    };
    let Ok(parent) = view.window().gtk_window() else {
        return PermissionResponse::Deny;
    };
    let dialog = MessageDialog::new(
        Some(&parent),
        DialogFlags::MODAL,
        MessageType::Question,
        ButtonsType::None,
        &format!("Allow Cutline Recorder to use your {device} for this preview and take?"),
    );
    dialog.add_button("Cancel", ResponseType::Cancel);
    dialog.add_button("Allow", ResponseType::Accept);
    dialog.set_default_response(ResponseType::Cancel);
    let response = dialog.run();
    dialog.close();
    if response == ResponseType::Accept {
        PermissionResponse::Allow
    } else {
        PermissionResponse::Deny
    }
}

fn open_window(app: &AppHandle, label: &str, path: &str) -> Result<()> {
    if focus(app, label) {
        return Ok(());
    }
    let port = app.state::<Engine>().port;
    let location = engine::url(port, path)?;
    let recorder = label == "recorder";
    let (width, height) = if recorder {
        (1080.0, 850.0)
    } else {
        (1440.0, 920.0)
    };
    let owner = app.clone();
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(location))
        .title(if recorder {
            "Cutline Recorder"
        } else {
            "Cutline Studio"
        })
        .inner_size(width, height)
        .min_inner_size(740., 530.)
        .center()
        .theme(Some(tauri::Theme::Dark))
        .background_color(tauri::window::Color(21, 22, 26, 255))
        .disable_drag_drop_handler()
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .on_navigation(move |url| {
            if !local_page(url, port) {
                return false;
            }
            // “Open editor” in the separate recorder returns to Studio rather
            // than creating a second copy of the project in the smaller window.
            if recorder && url.path() == "/edit" {
                let app = owner.clone();
                let url = url.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Some(main) = app.get_webview_window("main") {
                        if let Err(error) = main.navigate(url) {
                            alert(&app, error.to_string());
                            return;
                        }
                        focus(&app, "main");
                        if let Some(view) = app.get_webview_window("recorder") {
                            let _ = view.destroy();
                        }
                    }
                });
                return false;
            }
            true
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_page_load(|window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                startup_log(window.app_handle(), "Page load finished");
                let _ = window.show();
            }
        });
    #[cfg(target_os = "linux")]
    {
        builder = builder.on_permission_request(media_permission);
    }
    if let Ok(Some(monitor)) = app.primary_monitor() {
        let size = monitor.size().to_logical::<f64>(monitor.scale_factor());
        builder = builder.inner_size(
            width.min((size.width - 56.).max(740.)),
            height.min((size.height - 104.).max(530.)),
        );
    }
    let window = builder.build()?;
    let _ = window.set_focus();
    Ok(())
}

fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let mut menu = MenuBuilder::new(app);
    if cfg!(target_os = "macos") {
        let cutline = SubmenuBuilder::new(app, "Cutline")
            .about(None)
            .text("check-updates", "Check for Updates…")
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .quit()
            .build()?;
        menu = menu.item(&cutline);
    }
    let new_project = MenuItemBuilder::with_id("new", "New Project…")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let projects = MenuItemBuilder::with_id("projects", "Open Project…")
        .accelerator("CmdOrCtrl+O")
        .build(app)?;
    let record = MenuItemBuilder::with_id("recorder", "Record…")
        .accelerator("CmdOrCtrl+Shift+R")
        .build(app)?;
    let mut file = SubmenuBuilder::new(app, "File")
        .item(&new_project)
        .item(&projects)
        .separator()
        .item(&record)
        .text("export", "Export…")
        .separator()
        .text("workspace", "Show Projects Folder")
        .text("data", "Show Cutline Data Folder")
        .separator()
        .close_window();
    if !cfg!(target_os = "macos") {
        file = file.quit();
    }
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .text("agent", "Agent Tools")
        .text("versions", "Version History")
        .separator()
        .fullscreen()
        .build()?;
    let window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .build()?;
    let mut help = SubmenuBuilder::new(app, "Help").text("shortcuts", "Keyboard Shortcuts");
    if !cfg!(target_os = "macos") {
        help = help
            .text("check-updates", "Check for Updates…")
            .separator()
            .about(None);
    }
    menu.items(&[&file.build()?, &edit, &view, &window, &help.build()?])
        .build()
}

fn data_dir(app: &AppHandle) -> Result<PathBuf> {
    Ok(app.path().app_local_data_dir()?)
}
// Optional local startup diagnostics omit launch URLs, session tokens,
// device names and project contents.
fn startup_log(app: &AppHandle, message: &str) {
    if std::env::var_os("CUTLINE_LAUNCH_DIAGNOSTICS").is_none() {
        return;
    }
    use std::io::Write;
    if let Ok(dir) = data_dir(app) {
        let _ = std::fs::create_dir_all(&dir);
        if let Ok(mut log) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join("launch.log"))
        {
            let _ = writeln!(log, "{message}");
        }
    }
}
fn start(app: &AppHandle) -> Result<()> {
    startup_log(app, "Starting engine");
    let dir = app.path().resource_dir()?.join("engine");
    let (engine, path, rx) = Engine::launch(&dir, &data_dir(app)?)?;
    startup_log(app, "Local engine ready");
    app.manage(engine);
    open_window(app, "main", &path)?;
    startup_log(app, "Studio window created");
    engine::listen(app.clone(), rx);
    Ok(())
}

// Native close events do not reliably deliver beforeunload to WebKit.
// Ask before ending a take, render, or write and only exit on confirmation.
fn should_hold(app: &AppHandle) -> bool {
    let Some(engine) = app.try_state::<Engine>() else {
        return false;
    };
    if engine.stopping.load(Ordering::SeqCst) {
        return false;
    }
    if engine.updates.installing.load(Ordering::SeqCst) {
        return true;
    }
    if !engine.busy.load(Ordering::SeqCst) {
        return false;
    }
    if !engine.prompting.swap(true, Ordering::SeqCst) {
        let handle = app.clone();
        let message = "A recording, file transfer or export is still in progress. Quitting will interrupt it.";
        app.dialog()
            .message(message)
            .title("Quit Cutline?")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Quit anyway".into(),
                "Keep working".into(),
            ))
            .show(move |yes| {
                let engine = handle.state::<Engine>();
                engine.prompting.store(false, Ordering::SeqCst);
                if yes {
                    engine.stop();
                    handle.exit(0);
                }
            });
    }
    true
}

fn menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let action = event.id().as_ref();
    match action {
        "check-updates" => updates::check(app),
        "workspace" | "data" => {
            if let Ok(mut folder) = data_dir(app) {
                if action == "workspace" {
                    folder.push("workspaces");
                }
                if let Err(error) = open_system(folder.as_os_str()) {
                    alert(app, error.to_string());
                }
            }
        }
        "new" | "projects" | "recorder" | "export" | "agent" | "versions" | "shortcuts" => {
            if action == "recorder" && focus(app, "recorder") {
                return;
            }
            if let Some(window) = app.get_webview_window("main") {
                focus(app, "main");
                let event = format!("new CustomEvent('cutline-menu',{{detail:'{action}'}})");
                let _ = window.eval(format!("window.dispatchEvent({event})"));
            }
        }
        _ => {}
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if !focus(app, "main") {
                focus(app, "recorder");
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .menu(menu)
        .on_menu_event(menu_event)
        .setup(|app| {
            if let Err(error) = start(app.handle()) {
                startup_log(app.handle(), &format!("Launch error: {error}"));
                let handle = app.handle().clone();
                app.dialog()
                    .message(format!("Could not start Cutline.\n\n{error}"))
                    .title("Cutline")
                    .kind(MessageDialogKind::Error)
                    .show(move |_| handle.exit(1));
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Could not initialize Cutline");
    app.run(|app, event| match event {
        RunEvent::WindowEvent {
            event: WindowEvent::CloseRequested { api, .. },
            label,
            ..
        } => {
            if should_hold(app) {
                api.prevent_close()
            } else if label == "main" && focus(app, "recorder") {
                api.prevent_close();
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.hide();
                }
            }
        }
        RunEvent::WindowEvent {
            event: WindowEvent::Destroyed,
            label,
            ..
        } if label == "recorder" => {
            focus(app, "main");
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            focus(app, "main");
        }
        RunEvent::ExitRequested { api, .. } => {
            if should_hold(app) {
                api.prevent_exit()
            }
        }
        RunEvent::Exit => {
            if let Some(engine) = app.try_state::<Engine>() {
                engine.stop();
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn webview_stays_on_its_own_loopback_origin() {
        for path in ["/", "/edit?project=horizon", "/record"] {
            assert!(local_page(
                &format!("http://127.0.0.1:33000{path}").parse().unwrap(),
                33000
            ))
        }
        for other in [
            "http://127.0.0.1:33001/edit",
            "https://example.org",
            "file:///etc/hosts",
            "http://localhost:33000/",
            "http://127.0.0.1:33000/api/projects",
            "http://127.0.0.1:33000@host/",
        ] {
            assert!(!local_page(&other.parse().unwrap(), 33000))
        }
    }
}
