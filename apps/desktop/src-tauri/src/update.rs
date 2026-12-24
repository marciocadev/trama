//! Replaces this Trama with a newer one from GitHub. The page has no network, so it asks for it
//! here. It also decides when, and asks the user first.

use std::{path::Path, sync::Mutex, time::Duration};

use serde::Serialize;
use tauri::{
    AppHandle, Manager,
    ipc::Channel,
    utils::{config::BundleType, platform::bundle_type},
};
use tauri_plugin_updater::{Error as UpdaterError, Update, UpdaterExt};

use crate::{
    editor,
    engine::{Engines, Error, lock, with_login},
};

const PAGE: &str = "https://github.com/marciocadev/trama/releases/latest";
/// A slow download may take long. One that says nothing for this long has stopped.
const SILENCE: Duration = Duration::from_secs(30);

/// The newer version that `find` found.
#[derive(Default)]
pub struct Found(Mutex<Option<Package>>);

struct Package {
    update: Update,
    /// None until it is here and its signature is right.
    bytes: Option<Vec<u8>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewVersion {
    version: String,
    notes: String,
    /// False when the user has to install it.
    can_install: bool,
}

/// Asks GitHub for a newer version. `None` when there is none.
pub async fn find(app: &AppHandle, found: &Found) -> Result<Option<NewVersion>, Error> {
    let update = app
        .updater_builder()
        .configure_client(|client| client.connect_timeout(SILENCE).read_timeout(SILENCE))
        .build()?
        .check()
        .await?;
    let can_install = can_install(app);
    let news = update.as_ref().map(|update| NewVersion {
        version: update.version.clone(),
        notes: update.body.clone().unwrap_or_default(),
        can_install,
    });
    *lock(&found.0) = update.filter(|_| can_install).map(|update| Package {
        update,
        bytes: None,
    });
    Ok(news)
}

/// Downloads it and checks its signature. `progress` gets the percentage.
pub async fn download(found: &Found, progress: &Channel<u64>) -> Result<(), Error> {
    let update = lock(&found.0)
        .as_ref()
        .map(|package| package.update.clone())
        .ok_or(Error::NoUpdate)?;
    let (mut received, mut told) = (0, 0);
    let count = |size: usize, total: Option<u64>| {
        received += size as u64;
        let percent = total.map_or(0, |total| received * 100 / total.max(1));
        if percent > told {
            told = percent;
            // Fails only when the page is gone, and then nobody follows it.
            let _ = progress.send(percent);
        }
    };
    let bytes = update.download(count, || {}).await?;
    if let Some(package) = lock(&found.0).as_mut() {
        package.bytes = Some(bytes);
    }
    Ok(())
}

/// Puts it in the place of this app and opens it. Returns only when that fails.
pub fn install(app: &AppHandle, engines: &Engines, found: &Found) -> Result<(), Error> {
    let found = lock(&found.0);
    let Some(Package {
        update,
        bytes: Some(bytes),
    }) = found.as_ref()
    else {
        return Err(Error::NoUpdate);
    };
    // Windows does not replace a program that is running, and each engine is one. In every system,
    // the new app would find the projects taken.
    if !engines.end() {
        return Err(Error::EnginesRunning);
    }
    // On Windows, the installer closes this app and opens the new one.
    update.install(bytes)?;
    #[cfg(target_os = "linux")]
    if let Some(app_image) = app.env().appimage {
        // `restart` would pass on the variables of the old AppImage. The engines would then look for
        // libraries in a folder of /tmp that is gone, and that anybody can create again.
        let mut command = with_login(Path::new(&app_image));
        if command.current_dir("/").spawn().is_ok() {
            app.exit(0);
            return Ok(());
        }
    }
    app.restart()
}

/// Shows the page of the latest release in the browser.
pub fn open_page() -> Result<(), Error> {
    let (program, args): (_, &[&str]) = if cfg!(windows) {
        ("rundll32.exe", &["url.dll,FileProtocolHandler", PAGE])
    } else if cfg!(target_os = "macos") {
        ("open", &[PAGE])
    } else {
        ("xdg-open", &[PAGE])
    };
    let mut command = with_login(Path::new(program));
    command.args(args);
    editor::run(command)
}

/// A `.deb` or a `.rpm` belongs to the system. What a developer builds is not installed at all.
fn can_install(app: &AppHandle) -> bool {
    match bundle_type() {
        _ if tauri::is_dev() => false,
        Some(BundleType::Msi | BundleType::Nsis) => true,
        #[cfg(target_os = "linux")]
        Some(BundleType::AppImage) => app.env().appimage.is_some(),
        Some(BundleType::App) => tauri::process::current_binary(&app.env())
            .is_ok_and(|path| path.to_string_lossy().contains(".app/Contents/MacOS/")),
        _ => false,
    }
}

impl From<UpdaterError> for Error {
    fn from(error: UpdaterError) -> Self {
        eprintln!("The update failed: {error:?}");
        match error {
            UpdaterError::Reqwest(_) | UpdaterError::Network(_) | UpdaterError::ReleaseNotFound => {
                Self::UpdateUnreachable
            }
            UpdaterError::Minisign(_)
            | UpdaterError::Base64(_)
            | UpdaterError::SignatureUtf8(_)
            | UpdaterError::SignedVersionMismatch { .. }
            | UpdaterError::MissingSignedVersion
            | UpdaterError::InvalidUpdaterFormat => Self::UpdateRefused,
            other => Self::UpdateFailed(other.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wrong_package_is_not_a_missing_connection() {
        let code = |error: UpdaterError| Error::from(error).code();
        assert_eq!(code(UpdaterError::ReleaseNotFound), "update_unreachable");
        assert_eq!(code(UpdaterError::MissingSignedVersion), "update_refused");
        assert_eq!(code(UpdaterError::TempDirNotFound), "update_failed");
    }
}
