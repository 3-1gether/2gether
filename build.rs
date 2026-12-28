//! Compiles the pages' scripts (ts/) into web/, and puts the commit into the server, as
//! `TWOGETHER_COMMIT` (main.rs).

use std::fs::File;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use std::{env, fs, io};

fn git(args: &[&str]) -> Option<String> {
    let out = Command::new("git").args(args).output().ok()?;
    let text = String::from_utf8(out.stdout).ok()?;
    (out.status.success() && !text.trim().is_empty()).then(|| text.trim().to_owned())
}

/// Checks and compiles the scripts of both pages; a mistake in one fails the build.
fn compile_pages(out: &Path) {
    let tsc = Path::new("node_modules/.bin/tsc");
    assert!(
        tsc.exists(),
        "the pages need the TypeScript compiler: install Node.js, then run `npm ci --ignore-scripts`"
    );
    // At the same time, each into a folder of its own: they have scripts in common.
    let compilers = [("ts", "calls"), ("ts/admin", "office")].map(|(page, folder)| {
        let made = out.join(folder);
        let _ = fs::remove_dir_all(&made); // a script since renamed or removed
        let compiler = Command::new(tsc)
            .args(["-p", page, "--outDir"])
            .arg(&made)
            .stdout(Stdio::piped())
            .spawn();
        (page, made, compiler)
    });
    for (page, made, compiler) in compilers {
        match compiler.and_then(Child::wait_with_output) {
            Ok(out) if out.status.success() => {}
            Ok(out) => panic!(
                "mistakes in {page}:\n{}",
                String::from_utf8_lossy(&out.stdout)
            ),
            Err(e) => panic!("couldn't run {}: {e}", tsc.display()),
        }
        if let Err(e) = copy_changed(&made, Path::new("web")) {
            panic!("couldn't copy the scripts of {page} into web/: {e}");
        }
    }
}

/// Copies the files that differ, with a time before this build: cargo builds again when a file in
/// web/ is newer than its last build.
fn copy_changed(from: &Path, to: &Path) -> io::Result<()> {
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let to = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_changed(&entry.path(), &to)?;
            continue;
        }
        let script = fs::read(entry.path())?;
        if fs::read(&to).ok().as_ref() != Some(&script) {
            fs::write(&to, script)?;
            File::options()
                .write(true)
                .open(&to)?
                .set_modified(SystemTime::now() - Duration::from_mins(1))?;
        }
    }
    Ok(())
}

fn main() {
    println!("cargo::rerun-if-env-changed=TWOGETHER_COMMIT");
    for path in [
        "Cargo.toml",
        "Cargo.lock",
        "package-lock.json",
        "src",
        "ts",
        "web",
    ] {
        println!("cargo::rerun-if-changed={path}");
    }
    compile_pages(Path::new(&env::var_os("OUT_DIR").expect("cargo sets it")));
    // Git's own files that a commit or a checkout changes.
    for name in ["HEAD", "logs/HEAD"] {
        if let Some(path) = git(&["rev-parse", "--git-path", name])
            && fs::exists(&path).unwrap_or(false)
        {
            println!("cargo::rerun-if-changed={path}");
        }
    }
    // Given by a build without the repository (the Dockerfile), or Git's, with a + if files differ
    // from the commit. Without either, when it was built: each update must have another one.
    let commit = env::var("TWOGETHER_COMMIT")
        .ok()
        .filter(|c| !c.is_empty())
        .map(|c| c.chars().take(7).collect())
        .or_else(|| {
            git(&[
                "describe",
                "--always",
                "--abbrev=7",
                "--dirty=+",
                "--exclude=*",
            ])
        })
        .unwrap_or_else(|| {
            let now = SystemTime::now().duration_since(UNIX_EPOCH);
            format!("built-{}", now.map_or(0, |t| t.as_secs()))
        });
    // It goes into a script (/version.js).
    assert!(
        commit
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"+-".contains(&c)),
        "not a commit: {commit}"
    );
    println!("cargo::rustc-env=TWOGETHER_COMMIT={commit}");
}
