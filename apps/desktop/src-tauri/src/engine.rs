//! Runs one engine per project and passes its messages on without reading them.
//!
//! An engine ends when its stdin closes. That also happens if this process crashes, so nothing
//! here has to stop them.

use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Read, Write},
    path::Path,
    process::{ChildStdin, Command, Stdio},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    thread,
};

use serde::{Serialize, Serializer, ser::SerializeStruct};
use serde_json::Value;
use tauri::{AppHandle, Manager, ipc::Channel, path::BaseDirectory};

/// The operations of docs/protocol.md. A test in `apps/desktop/test` compares both lists.
const OPERATIONS: [&str; 12] = [
    "project.open",
    "project.enable",
    "prompt.submit",
    "prompt.cancel",
    "prompt.list",
    "graph.get",
    "plan.decide",
    "permission.decide",
    "change.content",
    "change.review",
    "change.assign",
    "files.search",
];
/// The engine uses `node:sqlite`, which needs no flag from this version on.
const MIN_NODE: (u32, u32) = (22, 13);
const STDERR_KEPT: usize = 4_000;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("This is not a folder Trama can open.")]
    NotAFolder,
    #[error("Trama needs Node 22.13 or later, and did not find Node.")]
    NodeMissing,
    #[error("Trama needs Node 22.13 or later, and found {0}.")]
    NodeOutdated(String),
    #[error("The engine is not running.")]
    NotRunning,
    #[error("This operation is not in the protocol.")]
    UnknownOperation,
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error(transparent)]
    Tauri(#[from] tauri::Error),
    #[error(transparent)]
    Notification(#[from] tauri_plugin_notification::Error),
}

impl Error {
    fn code(&self) -> &'static str {
        match self {
            Self::NotAFolder => "not_a_folder",
            Self::NodeMissing => "node_missing",
            Self::NodeOutdated(_) => "node_outdated",
            Self::NotRunning => "not_running",
            Self::UnknownOperation | Self::Io(_) | Self::Tauri(_) | Self::Notification(_) => {
                "internal"
            }
        }
    }
}

impl Serialize for Error {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut error = serializer.serialize_struct("Error", 2)?;
        error.serialize_field("code", self.code())?;
        error.serialize_field("message", &self.to_string())?;
        error.end()
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Output {
    Line {
        line: String,
    },
    /// The last message. `stderr` is the end of what the engine logged.
    Exited {
        stderr: String,
    },
}

struct Engine {
    stdin: ChildStdin,
    output: Arc<Mutex<Channel<Output>>>,
}

#[derive(Default)]
pub struct Engines(Arc<Mutex<HashMap<String, Engine>>>);

impl Engines {
    pub fn start(&self, app: &AppHandle, root: &str, output: Channel<Output>) -> Result<(), Error> {
        let mut engines = lock(&self.0);
        if let Some(engine) = engines.get(root) {
            // The page was reloaded. The engine and its run go on.
            *lock(&engine.output) = output;
            return Ok(());
        }
        if !Path::new(root).is_absolute() || !Path::new(root).is_dir() {
            return Err(Error::NotAFolder);
        }
        check_node()?;

        let resource = |name: &str| app.path().resolve(name, BaseDirectory::Resource);
        let mut child = node()
            .arg(resource("engine.mjs")?)
            .arg("--plugin")
            .arg(resource("plugin")?)
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let missing = || io::Error::other("the engine has no pipes");
        let stdin = child.stdin.take().ok_or_else(missing)?;
        let stdout = child.stdout.take().ok_or_else(missing)?;
        let stderr = child.stderr.take().ok_or_else(missing)?;

        let output = Arc::new(Mutex::new(output));
        engines.insert(
            root.to_owned(),
            Engine {
                stdin,
                output: Arc::clone(&output),
            },
        );
        drop(engines);

        let engines = Arc::clone(&self.0);
        let root = root.to_owned();
        let log = thread::spawn(move || read_log(stderr));
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                // Fails only when the page is gone, and then nobody needs the message.
                let _ = lock(&output).send(Output::Line { line });
            }
            let _ = child.wait();
            let stderr = log.join().unwrap_or_default();
            // Removed first, so that the page can start another one as soon as it hears of this.
            lock(&engines).remove(&root);
            let _ = lock(&output).send(Output::Exited { stderr });
        });
        Ok(())
    }

    pub fn send(&self, root: &str, request: &Value) -> Result<(), Error> {
        let known = request["op"]
            .as_str()
            .is_some_and(|op| OPERATIONS.contains(&op));
        if !known {
            return Err(Error::UnknownOperation);
        }
        let mut engines = lock(&self.0);
        let engine = engines.get_mut(root).ok_or(Error::NotRunning)?;
        // `Value` prints without line breaks, and the protocol has one message per line.
        writeln!(engine.stdin, "{request}").map_err(|_| Error::NotRunning)
    }
}

/// A panic in another thread leaves the map usable, so its poison is ignored.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn node() -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new("node");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn check_node() -> Result<(), Error> {
    let output = node().arg("--version").output().map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            Error::NodeMissing
        } else {
            error.into()
        }
    })?;
    let version = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    match parse_version(&version) {
        Some(found) if found >= MIN_NODE => Ok(()),
        _ => Err(Error::NodeOutdated(version)),
    }
}

/// Major and minor of a version such as `v22.13.0`.
fn parse_version(text: &str) -> Option<(u32, u32)> {
    let mut parts = text.strip_prefix('v')?.split('.');
    Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
}

/// Copies the log to our own stderr and returns its end.
fn read_log(mut stderr: impl Read) -> String {
    let mut kept = Vec::new();
    let mut buffer = [0; 1024];
    while let Ok(count @ 1..) = stderr.read(&mut buffer) {
        let _ = io::stderr().write_all(&buffer[..count]);
        kept.extend_from_slice(&buffer[..count]);
        if kept.len() > STDERR_KEPT {
            kept.drain(..kept.len() - STDERR_KEPT);
        }
    }
    String::from_utf8_lossy(&kept).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_of_node() {
        assert_eq!(parse_version("v22.13.0"), Some((22, 13)));
        assert!(parse_version("v24.0.0") >= Some(MIN_NODE));
        assert!(parse_version("v22.12.9") < Some(MIN_NODE));
        assert_eq!(parse_version("not found"), None);
    }

    #[test]
    fn only_operations_of_the_protocol_reach_an_engine() {
        let engines = Engines::default();
        let send = |request| engines.send("/project", &request).unwrap_err().code();
        assert_eq!(send(serde_json::json!({ "op": "shell.run" })), "internal");
        assert_eq!(send(serde_json::json!("project.open")), "internal");
        assert_eq!(
            send(serde_json::json!({ "op": "project.open" })),
            "not_running"
        );
    }

    #[test]
    fn the_log_keeps_its_end() {
        let text = format!("{}the reason", "x".repeat(10_000));
        let kept = read_log(text.as_bytes());
        assert_eq!(kept.len(), STDERR_KEPT);
        assert!(kept.ends_with("the reason"));
    }
}
