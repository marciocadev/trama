//! The window. It starts the engine, passes messages on and opens native dialogs.
//! Rules live in `packages/core`, never here.

mod editor;
mod engine;
mod wsl;

use engine::{Engines, Error, Output};
use serde_json::Value;
use std::{fs, path::PathBuf, thread, time::Duration};
use tauri::{AppHandle, Manager, State, ipc::Channel, path::BaseDirectory, webview::PageLoadEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;

/// Asks the user for a folder. `None` when they cancel.
#[tauri::command(async)]
fn pick_folder(app: AppHandle) -> Result<Option<String>, Error> {
    let Some(folder) = app
        .dialog()
        .file()
        .set_title("Open a project")
        .blocking_pick_folder()
    else {
        return Ok(None);
    };
    let path = folder.into_path().map_err(|_| Error::NotAFolder)?;
    path.into_os_string()
        .into_string()
        .map(Some)
        .map_err(|_| Error::NotAFolder)
}

/// Starts the engine of a project, or takes over the one that is already running.
#[tauri::command(async)]
fn engine_start(
    app: AppHandle,
    engines: State<'_, Engines>,
    root: String,
    output: Channel<Output>,
) -> Result<(), Error> {
    engines.start(&app, &root, output)
}

#[tauri::command(async)]
fn engine_send(engines: State<'_, Engines>, root: &str, request: Value) -> Result<(), Error> {
    engines.send(root, &request)
}

/// Asks the engine of a project to end, and says whether there was one.
#[tauri::command(async)]
fn engine_stop(engines: State<'_, Engines>, root: &str) -> bool {
    engines.stop(root)
}

/// Which of these programs are on this computer. The page knows the editors and where they are.
#[tauri::command(async)]
fn find_programs(groups: Vec<Vec<String>>) -> Vec<Option<PathBuf>> {
    editor::find(&groups)
}

/// Fails when `file_open` would not open the file, and says why.
#[tauri::command(async)]
fn file_check(root: &str, file: &str) -> Result<(), Error> {
    editor::file_of(root, file).map(drop)
}

/// Opens a file of the project in the editor of the user.
#[tauri::command(async)]
fn file_open(
    root: &str,
    file: &str,
    line: u32,
    program: &str,
    args: Vec<String>,
) -> Result<(), Error> {
    editor::open(root, file, line, program, &args)
}

/// The licenses of the software inside the app. `apps/desktop/resources.ts` writes the file.
#[tauri::command(async)]
fn licenses(app: AppHandle) -> Result<String, Error> {
    let file = app
        .path()
        .resolve("THIRD_PARTY_LICENSES.txt", BaseDirectory::Resource)?;
    Ok(fs::read_to_string(file)?)
}

/// Shows a system notification. The page decides when.
#[tauri::command(async)]
fn notify(app: AppHandle, title: String, body: String) -> Result<(), Error> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()?;
    Ok(())
}

/// # Panics
///
/// When the window cannot be created, for example without a display.
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            // A click on a notification brings the window back.
            let handle = app.handle().clone();
            app.notification().on_action(move |_| {
                if let Some(window) = handle.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            })?;
            Ok(())
        })
        // The window starts hidden, and the page shows it with the colours of the user. A page that
        // fails cannot do it, and nobody would know that Trama is open.
        .on_page_load(|webview, page| {
            if page.event() != PageLoadEvent::Finished {
                return;
            }
            let window = webview.window();
            thread::spawn(move || {
                thread::sleep(Duration::from_secs(3));
                if !window.is_visible().unwrap_or(false) {
                    let _ = window.show();
                }
            });
        })
        .manage(Engines::default())
        .invoke_handler(tauri::generate_handler![
            pick_folder,
            engine_start,
            engine_send,
            engine_stop,
            find_programs,
            file_check,
            file_open,
            licenses,
            notify
        ])
        .run(tauri::generate_context!())
        .expect("could not start Trama");
}
