//! Projects inside WSL, which Windows shows as `\\wsl.localhost\<distro>\<path>`.
//!
//! Their engine runs in the distribution, next to the project, its Node and its Claude Code. The
//! database is never opened through the network path, where its locks do not work.

use std::{ffi::OsStr, path::Path, process::Command};

/// Prepares the environment and then the engine.
const SCRIPT: &str = concat!(include_str!("login.sh"), include_str!("wsl.sh"));

#[derive(Debug, PartialEq, Eq)]
pub struct WslFolder {
    distro: String,
    /// The path that the distribution uses.
    path: String,
}

impl WslFolder {
    /// `None` for any other folder.
    pub fn parse(folder: &str) -> Option<Self> {
        let folder = folder.replace('/', "\\");
        let share = folder
            .strip_prefix(r"\\?\UNC\")
            .or_else(|| folder.strip_prefix(r"\\"))?;
        let (server, rest) = share.split_once('\\')?;
        if !["wsl.localhost", "wsl$"]
            .iter()
            .any(|name| server.eq_ignore_ascii_case(name))
        {
            return None;
        }
        let (distro, path) = rest.split_once('\\').unwrap_or((rest, ""));
        if distro.is_empty() {
            return None;
        }
        Some(Self {
            distro: distro.to_owned(),
            path: format!("/{}", path.trim_end_matches('\\').replace('\\', "/")),
        })
    }

    /// Starts the engine. Every value is an argument of its own, and none is part of the script.
    pub fn engine(&self, engine: &Path, plugin: &Path) -> Command {
        let mut command = Command::new("wsl.exe");
        command
            .args(["--distribution", &self.distro, "--cd", &self.path])
            .args(["--exec", "/bin/sh", "-c", SCRIPT, "sh"])
            .args([OsStr::new(&self.path), engine.as_ref(), plugin.as_ref()])
            // Otherwise its own messages are in UTF-16.
            .env("WSL_UTF8", "1");
        command
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_of_wsl() {
        let parse = |folder: &str| {
            WslFolder::parse(folder).map(|WslFolder { distro, path }| format!("{distro}:{path}"))
        };
        for (folder, expected) in [
            (
                r"\\wsl.localhost\Ubuntu\home\ana\my api",
                "Ubuntu:/home/ana/my api",
            ),
            (r"\\wsl$\Ubuntu-26.04\srv\", "Ubuntu-26.04:/srv"),
            (r"\\WSL.LOCALHOST\Debian", "Debian:/"),
            (r"\\?\UNC\wsl.localhost\Debian\srv", "Debian:/srv"),
            ("//wsl.localhost/Debian/srv", "Debian:/srv"),
        ] {
            assert_eq!(parse(folder).as_deref(), Some(expected), "{folder}");
        }
        for folder in [
            r"C:\Users\ana\my-api",
            r"\\server\wsl.localhost\Debian",
            r"\\wsl.localhost",
            r"\\wsl.localhost\",
            "/home/ana/wsl.localhost/api",
        ] {
            assert_eq!(parse(folder), None, "{folder}");
        }
    }

    #[test]
    fn values_are_arguments_and_not_part_of_the_script() {
        let folder = WslFolder::parse(r"\\wsl.localhost\Ubuntu\home\ana\$(touch x)").unwrap();
        let command = folder.engine(
            Path::new(r"C:\Program Files\Trama\engine.mjs"),
            Path::new(r"C:\plugin"),
        );
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_str().unwrap())
            .collect();
        assert_eq!(
            args,
            [
                "--distribution",
                "Ubuntu",
                "--cd",
                "/home/ana/$(touch x)",
                "--exec",
                "/bin/sh",
                "-c",
                SCRIPT,
                "sh",
                "/home/ana/$(touch x)",
                r"C:\Program Files\Trama\engine.mjs",
                r"C:\plugin",
            ]
        );
    }

    /// The part that runs inside the distribution, with stand-ins for its programs.
    #[cfg(unix)]
    mod script {
        use super::*;
        use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf, process::Output};

        struct Folder(PathBuf);

        impl Folder {
            fn new(name: &str) -> Self {
                let path =
                    std::env::temp_dir().join(format!("trama-{name}-{}", std::process::id()));
                fs::create_dir_all(path.join("my $(touch x) project")).unwrap();
                Self(path)
            }

            fn program(&self, name: &str, body: &str) {
                let path = self.0.join(name);
                fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
                fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            }

            fn run(&self, project: &Path) -> Output {
                Command::new("/bin/sh")
                    .args(["-c", SCRIPT, "sh"])
                    .arg(project)
                    .args([r"C:\Program Files\engine.mjs", r"C:\plugin"])
                    .env("PATH", format!("{}:/usr/bin:/bin", self.0.display()))
                    .env("SHELL", self.0.join("shell"))
                    .output()
                    .unwrap()
            }
        }

        impl Drop for Folder {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }

        #[test]
        fn starts_the_engine_with_the_environment_of_a_terminal() {
            let folder = Folder::new("start");
            // A shell that prints before, after and to stderr, and only then has Node.
            fs::create_dir_all(folder.0.join("late")).unwrap();
            folder.program(
                "shell",
                r#"echo "Welcome back"; echo noise >&2
export PATH="$(dirname "$0")/late:$PATH" FROM_TERMINAL="it's \"here\" $(printf 'a\nb')"
[ "$1 $2 $3" = "-l -i -c" ] && eval "$4"; echo bye"#,
            );
            folder.program("wslpath", r#"[ "$1" = -u ] && printf 'unix:%s\n' "$2""#);
            folder.program(
                "late/node",
                r#"[ "$1" = -e ] && exit; pwd -P; printf '%s|' "$@" "$FROM_TERMINAL"; cat"#,
            );
            let project = folder.0.join("my $(touch x) project");
            let output = folder.run(&project);
            assert!(output.status.success(), "{output:?}");
            assert_eq!(
                String::from_utf8(output.stdout).unwrap(),
                format!(
                    "{}\nunix:C:\\Program Files\\engine.mjs|--plugin|unix:C:\\plugin|it's \"here\" a\nb|",
                    project.canonicalize().unwrap().display()
                )
            );
        }

        #[test]
        fn says_what_is_missing() {
            let folder = Folder::new("missing");
            folder.program("shell", "exit 1");
            folder.program("wslpath", "echo x");
            let project = folder.0.join("my $(touch x) project");
            assert_ne!(folder.run(Path::new("/nonexistent")).status.code(), Some(0));
            // Shadows the one this computer may have in /usr/bin.
            folder.program("node", "echo v18.0.0 >&2; exit 42");
            assert_eq!(folder.run(&project).status.code(), Some(42));
        }
    }
}
