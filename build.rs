//! Puts the commit into the server, as `TWOGETHER_COMMIT` (main.rs).

use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};
use std::{env, fs};

fn git(args: &[&str]) -> Option<String> {
    let out = Command::new("git").args(args).output().ok()?;
    let text = String::from_utf8(out.stdout).ok()?;
    (out.status.success() && !text.trim().is_empty()).then(|| text.trim().to_owned())
}

fn main() {
    println!("cargo::rerun-if-env-changed=TWOGETHER_COMMIT");
    for path in ["Cargo.toml", "Cargo.lock", "src", "web"] {
        println!("cargo::rerun-if-changed={path}");
    }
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
