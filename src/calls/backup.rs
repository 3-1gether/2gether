//! Daily backups (docs/calls-api.md, Backups): the data directory, without the app on offer
//! (rebuilt from the source) and the backups themselves, and the groups directory, as
//! `2gether-<date>.tar.gz` (UTC) made by the system's `tar`, keeping the newest `keep`.
//! Set by `backups` in `data/calls.json`.

use std::fs;
use std::io;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use serde::Deserialize;
use time::{Date, OffsetDateTime};

#[derive(Clone, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Relative to the data directory.
    pub dir: String,
    /// 0 turns backups off.
    pub keep: usize,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            dir: "backups".into(),
            keep: 10,
        }
    }
}

static STARTED: AtomicBool = AtomicBool::new(false);

/// Checks every hour, from ten minutes after the start, that today has its backup (once per
/// process; tests call init again).
pub fn start(groups_dir: &Path) {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let groups = groups_dir.to_owned();
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(600));
        loop {
            let (data, s) = (super::data_dir(), super::settings().backups);
            if s.keep > 0 {
                match backup(
                    &data,
                    &groups,
                    &data.join(&s.dir),
                    OffsetDateTime::now_utc().date(),
                    s.keep,
                ) {
                    Ok(Some(file)) => log::info!("Backups: wrote {}", file.display()),
                    Ok(None) => {}
                    Err(e) => log::warn!("Backups: {}: {e}", data.join(&s.dir).display()),
                }
            }
            thread::sleep(Duration::from_secs(3600));
        }
    });
}

/// Makes `day`'s backup in `dir` unless it's there, then deletes all but the newest `keep`:
/// the file made, if any. Only the server's user can read them (password hashes, keys).
pub fn backup(
    data: &Path,
    groups: &Path,
    dir: &Path,
    day: Date,
    keep: usize,
) -> io::Result<Option<PathBuf>> {
    let name = format!("2gether-{day}.tar.gz");
    let file = dir.join(&name);
    let made = if file.exists() {
        None
    } else {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)?;
        let (data, groups, dir) = (
            fs::canonicalize(data)?,
            fs::canonicalize(groups)?,
            fs::canonicalize(dir)?,
        );
        let (data_parent, data_name) = split(&data)?;
        let (groups_parent, groups_name) = split(&groups)?;
        let tmp = dir.join(format!(".{name}.tmp"));
        let mut tar = Command::new("tar");
        tar.arg("-czf").arg(&tmp);
        // Exclusions come before the names: GNU tar applies them to the names after them.
        tar.arg(format!("--exclude={}/app", data_name.display()));
        if let Ok(inside) = dir.strip_prefix(&data) {
            tar.arg(format!(
                "--exclude={}/{}",
                data_name.display(),
                inside.display()
            ));
        }
        tar.arg("-C")
            .arg(data_parent)
            .arg(data_name)
            .arg("-C")
            .arg(groups_parent)
            .arg(groups_name);
        let status = tar.status()?;
        // GNU tar exits 1 when a file changed while it was read: the archive is still good.
        if !matches!(status.code(), Some(0 | 1)) {
            let _ = fs::remove_file(&tmp);
            return Err(io::Error::other(format!("tar: {status}")));
        }
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
        fs::rename(&tmp, &file)?;
        Some(file)
    };
    // Names sort by date.
    let mut all: Vec<PathBuf> = fs::read_dir(dir)?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("2gether-") && n.ends_with(".tar.gz"))
        })
        .collect();
    all.sort();
    for old in &all[..all.len().saturating_sub(keep)] {
        fs::remove_file(old)?;
    }
    Ok(made)
}

fn split(path: &Path) -> io::Result<(&Path, &Path)> {
    match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) => Ok((parent, Path::new(name))),
        _ => Err(io::Error::other(format!(
            "{}: not a directory to back up",
            path.display()
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{env, process};

    #[test]
    fn backs_up_data_and_groups_keeping_the_newest() {
        let root = env::temp_dir().join(format!("twogether-backup-{}", process::id()));
        let _ = fs::remove_dir_all(&root);
        let (data, groups) = (root.join("data"), root.join("groups"));
        for d in [data.join("var/calls"), data.join("app"), groups.clone()] {
            fs::create_dir_all(d).unwrap();
        }
        fs::write(data.join("calls.json"), "{}").unwrap();
        fs::write(data.join("var/calls/ann.json"), "{}").unwrap();
        fs::write(data.join("app/android.apk"), "apk").unwrap();
        fs::write(groups.join("calls.json"), "{}").unwrap();
        let dir = data.join("backups");
        // Older ones by another day's name: 12 of them, plus a file that isn't a backup.
        fs::create_dir_all(&dir).unwrap();
        for day in 1..=12 {
            fs::write(dir.join(format!("2gether-2026-11-{day:02}.tar.gz")), "").unwrap();
        }
        fs::write(dir.join("notes.txt"), "").unwrap();

        let day = Date::from_calendar_date(2026, time::Month::December, 15).unwrap();
        let file = backup(&data, &groups, &dir, day, 10)
            .unwrap()
            .expect("made");
        assert_eq!(file.file_name().unwrap(), "2gether-2026-12-15.tar.gz");
        assert_eq!(
            fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let list = Command::new("tar").arg("-tzf").arg(&file).output().unwrap();
        let list = String::from_utf8(list.stdout).unwrap();
        for has in [
            "data/calls.json",
            "data/var/calls/ann.json",
            "groups/calls.json",
        ] {
            assert!(list.lines().any(|l| l == has), "{has} missing:\n{list}");
        }
        assert!(
            !list.contains("app/") && !list.contains("backups"),
            "app or backups included:\n{list}"
        );

        let mut left: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        let mut want: Vec<String> = (4..=12)
            .map(|d| format!("2gether-2026-11-{d:02}.tar.gz"))
            .collect();
        want.extend(["2gether-2026-12-15.tar.gz".into(), "notes.txt".into()]);
        assert_eq!(left, want, "the newest 10 and the other file");

        // Again the same day: nothing new.
        assert!(backup(&data, &groups, &dir, day, 10).unwrap().is_none());
        fs::remove_dir_all(&root).unwrap();
    }

    /// The disk has a file the server may not read: no half backup stands in for a whole one, and
    /// yesterday's, which has everything, stays, even with room for one only.
    #[test]
    fn a_failed_backup_keeps_yesterdays() {
        let root = tempfile::tempdir().unwrap();
        let (data, groups) = (root.path().join("data"), root.path().join("groups"));
        let dir = data.join("backups");
        for d in [&data, &groups, &dir] {
            fs::create_dir_all(d).unwrap();
        }
        let photo = data.join("photo.jpg");
        fs::write(&photo, "photo").unwrap();
        let day = Date::from_calendar_date(2026, time::Month::December, 15).unwrap();
        let yesterdays = backup(&data, &groups, &dir, day, 1).unwrap().unwrap();

        fs::set_permissions(&photo, fs::Permissions::from_mode(0o000)).unwrap();
        if fs::read(&photo).is_ok() {
            return; // root reads everything
        }
        assert!(backup(&data, &groups, &dir, day.next_day().unwrap(), 1).is_err());
        let left: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        assert_eq!(left, [yesterdays]);
    }
}
