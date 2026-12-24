//! Opens a file of a project in the editor that the user chose.
//!
//! The names of the files come from Claude. No shell reads them, and the default program of the
//! system is never used: on Windows it would run a `.bat` or a `.js`.

use std::{
    env, fs,
    path::{self, Component, Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

use crate::engine::{Error, hide_console, with_login};

/// An editor that fails does it at once. One that is still running after this has opened.
/// The tests only open programs that end, and a busy computer may take long to start one.
const FAILS_WITHIN: Duration = Duration::from_secs(if cfg!(test) { 60 } else { 5 });

/// The first program that exists in each group of places. A place is a name to look for in the
/// `PATH`, or a path that may start with `~/` or `%NAME%/` and have `*` for any one folder.
pub fn find(groups: &[Vec<String>]) -> Vec<Option<PathBuf>> {
    let has_name = groups.iter().flatten().any(|place| is_name(place));
    let folders = if has_name {
        path_of_login()
    } else {
        Vec::new()
    };
    groups
        .iter()
        .map(|places| places.iter().find_map(|place| locate(place, &folders)))
        .collect()
}

/// Where a file of the project is. Fails when it is not there, or when it is outside.
pub fn file_of(root: &str, file: &str) -> Result<PathBuf, Error> {
    let root = Path::new(root);
    let file: PathBuf = Path::new(file).components().collect();
    let stays_inside = file
        .components()
        .all(|part| matches!(part, Component::Normal(_)));
    if !root.is_absolute() || !stays_inside {
        return Err(Error::FileOutside);
    }
    let path = root.join(file);
    let real = |path: &Path| path.canonicalize().map_err(|_| Error::FileMissing);
    // A link may still lead somewhere else.
    if !real(&path)?.starts_with(real(root)?) {
        return Err(Error::FileOutside);
    }
    if !path.is_file() {
        return Err(Error::FileMissing);
    }
    Ok(path)
}

/// Starts the editor. In each argument, `{file}` is the path of the file and `{line}` the line.
pub fn open(
    root: &str,
    file: &str,
    line: u32,
    program: &str,
    args: &[String],
) -> Result<(), Error> {
    let path = file_of(root, file)?;
    let program = Path::new(program);
    if !is_program(program) {
        return Err(Error::EditorMissing);
    }
    let mut command = with_login(program);
    command.args(fill(args, &path, line));
    run(command)
}

/// The path is absolute, so a file name that starts with `-` is never an option.
fn fill(args: &[String], file: &Path, line: u32) -> Vec<String> {
    let (file, line) = (file.to_string_lossy(), line.to_string());
    args.iter()
        // The file comes last, because its name may have `{line}` in it.
        .map(|arg| arg.replace("{line}", &line).replace("{file}", &file))
        .collect()
}

/// Starts a program of the user, and leaves it on its own.
pub fn run(mut command: Command) -> Result<(), Error> {
    hide_console(&mut command);
    // It may outlive Trama, and a pipe would not.
    let mut editor = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let (ended, end) = mpsc::channel();
    thread::spawn(move || ended.send(editor.wait()));
    match end.recv_timeout(FAILS_WITHIN) {
        Ok(status) if !status.as_ref().is_ok_and(|status| status.success()) => {
            Err(Error::EditorFailed(status?))
        }
        _ => Ok(()),
    }
}

fn is_name(place: &str) -> bool {
    !place.contains(path::is_separator)
}

fn locate(place: &str, folders: &[PathBuf]) -> Option<PathBuf> {
    // Windows looks for `code.exe` when someone writes `code`.
    let suffix = env::consts::EXE_SUFFIX;
    let mut place = place.to_owned();
    if !place.to_ascii_lowercase().ends_with(suffix) {
        place.push_str(suffix);
    }
    if is_name(&place) {
        return folders
            .iter()
            .map(|folder| folder.join(&place))
            .find(|path| is_program(path));
    }
    // Collecting the parts gives them the separator of the system.
    let path: PathBuf = expand(&place)?.components().collect();
    let Some(any) = path.components().position(|part| part.as_os_str() == "*") else {
        return is_program(&path).then_some(path);
    };
    let before: PathBuf = path.components().take(any).collect();
    let after: PathBuf = path.components().skip(any + 1).collect();
    let mut found: Vec<_> = fs::read_dir(before)
        .ok()?
        .flatten()
        .map(|entry| entry.path().join(&after))
        .filter(|path| is_program(path))
        .collect();
    // The folders have the version in their name, so the last one is the newest.
    found.sort();
    found.pop()
}

fn expand(place: &str) -> Option<PathBuf> {
    if let Some(rest) = place.strip_prefix("~/") {
        return Some(env::home_dir()?.join(rest));
    }
    let Some((name, rest)) = place
        .strip_prefix('%')
        .and_then(|rest| rest.split_once('%'))
    else {
        return Some(PathBuf::from(place));
    };
    let rest = rest.strip_prefix(path::is_separator)?;
    Some(PathBuf::from(env::var_os(name)?).join(rest))
}

/// Scripts of Windows (`.cmd`, `.bat`) do not count: `cmd.exe` would read the name of the file.
fn is_program(path: &Path) -> bool {
    if !path.is_absolute() || !path.is_file() {
        return false;
    }
    #[cfg(windows)]
    {
        path.extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|file| file.permissions().mode() & 0o111 != 0)
    }
}

/// The folders of the `PATH` that a terminal of the user has. A relative one could be anywhere.
fn path_of_login() -> Vec<PathBuf> {
    #[cfg(windows)]
    let path = env::var_os("PATH").unwrap_or_default();
    #[cfg(unix)]
    let path = {
        use std::os::unix::ffi::OsStringExt;
        with_login(Path::new("/bin/sh"))
            .args(["-c", r#"printf %s "$PATH""#])
            .stdin(Stdio::null())
            .output()
            .map(|output| std::ffi::OsString::from_vec(output.stdout))
            .unwrap_or_default()
    };
    env::split_paths(&path)
        .filter(|folder| folder.is_absolute())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let path = env::temp_dir().join(format!("trama-editor-{name}-{}", std::process::id()));
            fs::create_dir_all(path.join("project/src")).unwrap();
            Self(path)
        }

        fn root(&self) -> String {
            self.0.join("project").to_str().unwrap().to_owned()
        }

        fn write(&self, file: &str) -> PathBuf {
            let path = self.0.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, "x").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            }
            path
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// Stands in for an editor, and writes down the arguments it got.
    fn node() -> String {
        let folders: Vec<_> = env::split_paths(&env::var_os("PATH").unwrap()).collect();
        let node = locate("node", &folders).expect("the tests need Node");
        node.to_str().unwrap().to_owned()
    }

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|&value| value.to_owned()).collect()
    }

    #[test]
    fn the_name_of_a_file_is_only_a_name() {
        const SCRIPT: &str = "const fs = require('fs'), [, out, ...args] = process.argv; \
            fs.writeFileSync(out + '.part', JSON.stringify(args)); fs.renameSync(out + '.part', out)";
        let folder = Folder::new("names");
        let node = node();
        let mut names = vec![
            "src/my file.ts",
            "a&b.ts",
            "$HOME $(touch x) `touch y`.ts",
            "100%PATH%.ts",
            "it's; ^caret!.ts",
            "-rf",
            "--goto.ts",
            "src/{line}.ts",
            "ação.ts",
        ];
        if cfg!(unix) {
            names.extend([
                "\"quoted\".ts",
                "back\\slash.ts",
                "two\nlines.ts",
                "a|b>c.ts",
            ]);
        }
        for (index, name) in names.into_iter().enumerate() {
            let file = folder.write(&format!("project/{name}"));
            // With the separator of the system, which is how an editor gets it.
            let file: PathBuf = file.components().collect();
            let file = file.to_str().unwrap();
            let out = folder.0.join(format!("args-{index}.json"));
            let args = strings(&[
                "-e",
                SCRIPT,
                out.to_str().unwrap(),
                "--line",
                "{line}",
                "{file}",
                "{file}:{line}",
            ]);
            open(&folder.root(), name, 42, &node, &args).unwrap();
            let start = Instant::now();
            while !out.exists() && start.elapsed() < Duration::from_secs(20) {
                thread::sleep(Duration::from_millis(20));
            }
            let got: Vec<String> = serde_json::from_slice(&fs::read(&out).unwrap()).unwrap();
            assert_eq!(got, ["--line", "42", file, &format!("{file}:42")], "{name}");
        }
    }

    #[test]
    fn only_files_of_the_project() {
        let folder = Folder::new("inside");
        folder.write("project/src/a.ts");
        let secret = folder.write("secret.txt");
        let code = |file: &str| {
            file_of(&folder.root(), file)
                .err()
                .map(|error| error.code())
        };
        assert_eq!(code("src/a.ts"), None);
        assert_eq!(code("src/b.ts"), Some("file_missing"));
        assert_eq!(code("src"), Some("file_missing"));
        assert_eq!(code(""), Some("file_missing"));
        assert_eq!(code("../secret.txt"), Some("file_outside"));
        assert_eq!(code("src/../../secret.txt"), Some("file_outside"));
        assert_eq!(code(secret.to_str().unwrap()), Some("file_outside"));
        assert_eq!(
            file_of("project", "src/a.ts").unwrap_err().code(),
            "file_outside"
        );
        #[cfg(unix)]
        {
            let link = |to: &str, name: &str| {
                std::os::unix::fs::symlink(to, folder.0.join("project").join(name)).unwrap();
            };
            link("src/a.ts", "inside.ts");
            link("../secret.txt", "outside.ts");
            link("..", "up");
            assert_eq!(code("inside.ts"), None);
            assert_eq!(code("outside.ts"), Some("file_outside"));
            assert_eq!(code("up/secret.txt"), Some("file_outside"));
        }
    }

    #[test]
    fn an_editor_that_does_not_open_says_so() {
        let folder = Folder::new("fails");
        folder.write("project/a.ts");
        let code = |program: &str, args: &[&str]| {
            open(&folder.root(), "a.ts", 1, program, &strings(args))
                .err()
                .map(|error| error.code())
        };
        assert_eq!(code("node", &["{file}"]), Some("editor_missing"));
        let gone = folder.0.join(format!("gone{}", env::consts::EXE_SUFFIX));
        assert_eq!(
            code(gone.to_str().unwrap(), &["{file}"]),
            Some("editor_missing")
        );
        let script = folder.write("editor.cmd");
        if cfg!(windows) {
            assert_eq!(
                code(script.to_str().unwrap(), &["{file}"]),
                Some("editor_missing")
            );
        }
        assert_eq!(
            code(&node(), &["-e", "process.exit(3)"]),
            Some("editor_failed")
        );
        assert_eq!(code(&node(), &["-e", "0"]), None);
    }

    #[test]
    fn programs_are_found_by_name_or_by_place() {
        let folder = Folder::new("find");
        let suffix = env::consts::EXE_SUFFIX;
        let old = folder.write(&format!("apps/IDE 2025.3/bin/ide{suffix}"));
        let new = folder.write(&format!("apps/IDE 2026.1/bin/ide{suffix}"));
        folder.write("apps/other/readme.txt");
        let folders = [folder.0.join("nothing"), new.parent().unwrap().to_owned()];
        assert_eq!(locate("ide", &folders).as_ref(), Some(&new));
        assert_eq!(locate("missing", &folders), None);
        let place = |path: PathBuf| locate(path.to_str().unwrap(), &[]);
        assert_eq!(place(old.clone()), Some(old));
        assert_eq!(place(folder.0.join("apps/*/bin/ide")), Some(new));
        assert_eq!(place(folder.0.join("apps/*/bin/missing")), None);
        assert_eq!(place(folder.0.join("nothing/*/ide")), None);
        // A folder, and a path that depends on where Trama started.
        assert_eq!(place(folder.0.join("apps")), None);
        assert_eq!(locate("./ide", &folders), None);
    }

    #[test]
    fn places_of_the_user() {
        let home = env::home_dir().unwrap();
        assert_eq!(expand("~/bin/ide"), Some(home.join("bin/ide")));
        assert_eq!(expand("%TRAMA_NOT_SET%/ide.exe"), None);
        assert_eq!(expand("/opt/ide"), Some(PathBuf::from("/opt/ide")));
        if cfg!(windows) {
            let local = PathBuf::from(env::var_os("LOCALAPPDATA").unwrap());
            for place in [
                r"%LOCALAPPDATA%\Programs\ide.exe",
                "%LOCALAPPDATA%/Programs/ide.exe",
            ] {
                assert_eq!(expand(place), Some(local.join(r"Programs\ide.exe")));
            }
        }
    }
}
