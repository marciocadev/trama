//! The window. It starts the engine, passes messages on and opens native dialogs.
//! Rules live in `packages/core`, never here.

mod engine;

use engine::{Engines, Error, Output};
use serde_json::Value;
use tauri::{AppHandle, State, ipc::Channel};
use tauri_plugin_dialog::DialogExt;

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

/// # Panics
///
/// When the window cannot be created, for example without a display.
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Engines::default())
        .invoke_handler(tauri::generate_handler![
            pick_folder,
            engine_start,
            engine_send
        ])
        .run(tauri::generate_context!())
        .expect("could not start Trama");
}
