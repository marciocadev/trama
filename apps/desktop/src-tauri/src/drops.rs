//! Files that the user drops on the window, for Linux, where WebKit does not give them to the page.
//! In the other systems the page takes them alone, and `dragDropEnabled` is off.

use std::{
    fs, io,
    path::PathBuf,
    sync::{Mutex, PoisonError},
};

use tauri::{DragDropEvent, ipc::Channel};

use crate::engine::Error;

/// No photo is larger, and nothing here waits for a film to be read.
const MAX_BYTES: u64 = 100 * 1024 * 1024;

#[derive(Default)]
pub struct Drops(Mutex<State>);

#[derive(Default)]
struct State {
    page: Option<Channel<Vec<String>>>,
    /// Only what the user dropped can be read, and the page never hears of the path.
    files: Vec<PathBuf>,
}

impl Drops {
    /// Tells the page the name of each file. After a reload the new page takes the place.
    pub fn follow(&self, page: Channel<Vec<String>>) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).page = Some(page);
    }

    pub fn hear(&self, event: &DragDropEvent) {
        let DragDropEvent::Drop { paths, .. } = event else {
            return;
        };
        let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        state.files.clone_from(paths);
        let names = paths
            .iter()
            .map(|path| path.file_name().unwrap_or(path.as_os_str()))
            .map(|name| name.to_string_lossy().into_owned())
            .collect();
        if let Some(page) = &state.page {
            // A page that is gone has nowhere to put them.
            let _ = page.send(names);
        }
    }

    pub fn read(&self, index: usize) -> Result<Vec<u8>, Error> {
        let state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let path = state.files.get(index).cloned().ok_or(Error::FileMissing)?;
        drop(state);
        let about = fs::metadata(&path)?;
        // Reading a pipe would never end.
        if !about.is_file() || about.len() > MAX_BYTES {
            return Err(io::Error::from(io::ErrorKind::InvalidInput).into());
        }
        Ok(fs::read(path)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;
    use tauri::PhysicalPosition;

    fn drop_of(paths: Vec<PathBuf>) -> DragDropEvent {
        DragDropEvent::Drop {
            paths,
            position: PhysicalPosition::new(0.0, 0.0),
        }
    }

    #[test]
    fn only_what_was_dropped_can_be_read() {
        let folder = env::temp_dir().join(format!("trama-drops-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let file = folder.join("a picture.png");
        fs::write(&file, b"bytes").unwrap();

        let drops = Drops::default();
        assert!(drops.read(0).is_err());
        drops.hear(&drop_of(vec![folder.clone(), file.clone()]));
        assert!(drops.read(0).is_err(), "a folder");
        assert_eq!(drops.read(1).unwrap(), b"bytes");
        assert!(drops.read(2).is_err());

        // What was dropped before is out of reach.
        drops.hear(&drop_of(vec![folder.clone()]));
        assert!(drops.read(1).is_err());
        fs::remove_dir_all(folder).unwrap();
    }
}
