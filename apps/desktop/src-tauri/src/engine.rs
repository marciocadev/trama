//! Runs one engine per project and passes its messages on without reading them.
//!
//! An engine ends when its stdin closes. That also happens if this process crashes, so nothing
//! here has to stop them.

use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{ChildStdin, Command, ExitStatus, Stdio},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant},
};

use serde::{Serialize, Serializer, ser::SerializeStruct};
use serde_json::Value;
use tauri::{AppHandle, Manager, ipc::Channel, path::BaseDirectory};

use crate::wsl::WslFolder;

/// The operations of docs/protocol.md. A test in `apps/desktop/test` compares both lists.
const OPERATIONS: [&str; 23] = [
    "project.open",
    "project.enable",
    "prompt.submit",
    "prompt.cancel",
    "prompt.list",
    "prompt.image",
    "graph.get",
    "plan.decide",
    "permission.decide",
    "change.content",
    "change.review",
    "change.assign",
    "undo.preview",
    "undo.apply",
    "checks.set",
    "checks.run",
    "checks.stop",
    "models.list",
    "plugin.installed",
    "usage.total",
    "files.search",
    "files.list",
    "file.read",
];
/// Exit codes of wsl.sh.
const NODE_MISSING: i32 = 41;
const NODE_OUTDATED: i32 = 42;
const STDERR_KEPT: usize = 4_000;
const ENDS_WITHIN: Duration = Duration::from_secs(20);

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
    #[error("This file is no longer in the project.")]
    FileMissing,
    #[error("This file is outside the project, so Trama does not open it.")]
    FileOutside,
    #[error("Trama did not find the editor.")]
    EditorMissing,
    #[error("The editor stopped with an error ({0}).")]
    EditorFailed(ExitStatus),
    #[error("GitHub did not answer as expected. Check the connection and try again.")]
    UpdateUnreachable,
    #[error("The download is damaged, or is not from Trama. Nothing was installed.")]
    UpdateRefused,
    #[error("Trama could not install the new version: {0}")]
    UpdateFailed(String),
    #[error("There is no new version to install.")]
    NoUpdate,
    #[error("A project did not close, so nothing was installed. Close it and try again.")]
    EnginesRunning,
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error(transparent)]
    Tauri(#[from] tauri::Error),
    #[error(transparent)]
    Notification(#[from] tauri_plugin_notification::Error),
}

impl Error {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::NotAFolder => "not_a_folder",
            Self::NodeMissing => "node_missing",
            Self::NodeOutdated(_) => "node_outdated",
            Self::NotRunning => "not_running",
            Self::FileMissing => "file_missing",
            Self::FileOutside => "file_outside",
            Self::EditorMissing => "editor_missing",
            Self::EditorFailed(_) => "editor_failed",
            Self::UpdateUnreachable => "update_unreachable",
            Self::UpdateRefused => "update_refused",
            Self::UpdateFailed(_) => "update_failed",
            Self::NoUpdate => "no_update",
            Self::EnginesRunning => "engines_running",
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

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Output {
    Line {
        line: String,
    },
    /// The last message. `stderr` is the end of what the engine logged.
    Exited {
        stderr: String,
        problem: Option<Error>,
    },
}

struct Engine {
    /// None once the engine was asked to end.
    stdin: Option<ChildStdin>,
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

        let resource = |name: &str| app.path().resolve(name, BaseDirectory::Resource);
        let (engine, plugin) = (resource("engine.mjs")?, resource("plugin")?);
        let mut child = engine_command(root, &engine, &plugin)?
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
                stdin: Some(stdin),
                output: Arc::clone(&output),
            },
        );
        drop(engines);

        let engines = Arc::clone(&self.0);
        let root = root.to_owned();
        let log = thread::spawn(move || read_log(stderr));
        thread::spawn(move || {
            // WSL may print here too, in any encoding.
            for line in BufReader::new(stdout).split(b'\n').map_while(Result::ok) {
                let line = String::from_utf8_lossy(&line).into_owned();
                // Fails only when the page is gone, and then nobody needs the message.
                let _ = lock(&output).send(Output::Line { line });
            }
            let status = child.wait();
            let stderr = log.join().unwrap_or_default();
            let problem = status.ok().and_then(|status| explain(status, &stderr));
            // Removed first, so that the page can start another one as soon as it hears of this.
            lock(&engines).remove(&root);
            let _ = lock(&output).send(Output::Exited { stderr, problem });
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
        let stdin = engine.stdin.as_mut().ok_or(Error::NotRunning)?;
        writeln!(stdin, "{request}").map_err(|_| Error::NotRunning)
    }

    /// Asks an engine to end, as closing the app does, and says whether there was one.
    /// `Output::Exited` comes when it is gone.
    pub fn stop(&self, root: &str) -> bool {
        lock(&self.0)
            .get_mut(root)
            .map(|engine| engine.stdin = None)
            .is_some()
    }

    /// Asks all of them to end, and says whether they did. Claude has 5 seconds to stop.
    pub fn end(&self) -> bool {
        for engine in lock(&self.0).values_mut() {
            engine.stdin = None;
        }
        let limit = Instant::now() + ENDS_WITHIN;
        while !lock(&self.0).is_empty() {
            if Instant::now() > limit {
                return false;
            }
            thread::sleep(Duration::from_millis(50));
        }
        true
    }
}

/// A panic in another thread leaves the map usable, so its poison is ignored.
pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The engine runs where the project is: in WSL, or here with the Node that comes with the app.
fn engine_command(root: &str, engine: &Path, plugin: &Path) -> io::Result<Command> {
    let mut command = match WslFolder::parse(root) {
        Some(folder) if cfg!(windows) => folder.engine(engine, plugin),
        _ => {
            let mut command = with_login(&own_node()?);
            command
                .arg(engine)
                .arg("--plugin")
                .arg(plugin)
                .current_dir(root);
            command
        }
    };
    hide_console(&mut command);
    Ok(command)
}

/// Windows opens a console for a program that has no window of its own.
#[cfg(windows)]
pub fn hide_console(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(unix)]
pub fn hide_console(_: &mut Command) {}

/// `scripts/prepare-sidecar.mjs` downloads it, and the bundle puts it next to the app.
fn own_node() -> io::Result<PathBuf> {
    let app = std::env::current_exe()?;
    Ok(app.with_file_name(format!("trama-node{}", std::env::consts::EXE_SUFFIX)))
}

/// Windows gives every program the same environment.
#[cfg(windows)]
pub fn with_login(program: &Path) -> Command {
    Command::new(program)
}

/// An app that starts from an icon does not have the PATH of a terminal, where Claude Code may be.
#[cfg(unix)]
pub fn with_login(program: &Path) -> Command {
    const SCRIPT: &str = concat!(include_str!("login.sh"), "exec \"$@\"\n");
    let mut command = Command::new("/bin/sh");
    command.args(["-c", SCRIPT, "sh"]).arg(program);
    if let Ok(folder) = std::env::var("APPDIR") {
        for (name, value) in without_app_image(&folder, std::env::vars_os()) {
            match value {
                Some(value) => command.env(name, value),
                None => command.env_remove(name),
            };
        }
    }
    command
}

/// The variables that an AppImage sets for itself, as they were before. Claude passes them on to
/// what it runs, and Python, for one, does not start with the `PYTHONHOME` of another system.
#[cfg(unix)]
fn without_app_image<Text: AsRef<std::ffi::OsStr>>(
    folder: &str,
    variables: impl Iterator<Item = (Text, Text)>,
) -> Vec<(Text, Option<String>)> {
    const OWN: [&str; 4] = ["APPIMAGE", "ARGV0", "OWD", "PYTHONDONTWRITEBYTECODE"];
    variables
        .filter_map(|(name, value)| {
            if OWN.iter().any(|own| name.as_ref() == *own) {
                return Some((name, None));
            }
            // It puts its own folders before the ones that were there.
            let value = value
                .as_ref()
                .to_str()
                .filter(|value| value.contains(folder))?;
            let kept: Vec<_> = value
                .split(':')
                .filter(|part| !part.is_empty() && !part.starts_with(folder))
                .collect();
            Some((name, Some(kept.join(":")).filter(|kept| !kept.is_empty())))
        })
        .collect()
}

/// What the page can explain better than the log.
fn explain(status: ExitStatus, stderr: &str) -> Option<Error> {
    match status.code()? {
        NODE_MISSING => Some(Error::NodeMissing),
        NODE_OUTDATED => {
            let version = stderr.lines().last().unwrap_or_default();
            Some(Error::NodeOutdated(version.trim().to_owned()))
        }
        _ => None,
    }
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
    #[cfg(unix)]
    fn an_app_image_keeps_its_variables_to_itself() {
        let before = [
            ("APPDIR", "/tmp/.mount_x"),
            ("ARGV0", "Trama.AppImage"),
            ("PYTHONHOME", "/tmp/.mount_x/usr/"),
            (
                "PATH",
                "/tmp/.mount_x/usr/bin/:/tmp/.mount_x/bin/:/usr/bin:/bin",
            ),
            ("LD_LIBRARY_PATH", "/tmp/.mount_x/usr/lib/::/opt/mine"),
            ("HOME", "/home/ana"),
        ];
        let changed = without_app_image("/tmp/.mount_x", before.into_iter());
        let changed: Vec<_> = changed
            .iter()
            .map(|(name, value)| (*name, value.as_deref()))
            .collect();
        assert_eq!(
            changed,
            [
                ("APPDIR", None),
                ("ARGV0", None),
                ("PYTHONHOME", None),
                ("PATH", Some("/usr/bin:/bin")),
                ("LD_LIBRARY_PATH", Some("/opt/mine")),
            ]
        );
    }

    #[test]
    #[cfg(unix)]
    fn problems_of_node_in_wsl() {
        use std::os::unix::process::ExitStatusExt;
        let code = |code: i32| {
            explain(ExitStatus::from_raw(code << 8), "noise\nv18.1.0\n").map(|e| e.to_string())
        };
        assert!(code(NODE_MISSING).unwrap().contains("did not find Node"));
        assert!(code(NODE_OUTDATED).unwrap().ends_with("found v18.1.0."));
        assert_eq!(code(1), None);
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

    /// An update may only begin when no engine is left.
    #[test]
    #[cfg(unix)]
    fn every_engine_is_gone_at_the_end() {
        let engines = Engines::default();
        assert!(engines.end());
        for root in ["/a", "/b"] {
            // Like an engine, it goes on until its stdin closes.
            let mut child = Command::new("cat").stdin(Stdio::piped()).spawn().unwrap();
            let engine = Engine {
                stdin: child.stdin.take(),
                output: Arc::new(Mutex::new(Channel::new(|_| Ok(())))),
            };
            lock(&engines.0).insert(root.into(), engine);
            let all = engines.0.clone();
            thread::spawn(move || {
                child.wait().unwrap();
                thread::sleep(Duration::from_millis(100));
                lock(&all).remove(root);
            });
        }
        assert!(engines.end());
        assert!(lock(&engines.0).is_empty());
    }

    #[test]
    fn the_log_keeps_its_end() {
        let text = format!("{}the reason", "x".repeat(10_000));
        let kept = read_log(text.as_bytes());
        assert_eq!(kept.len(), STDERR_KEPT);
        assert!(kept.ends_with("the reason"));
    }
}
