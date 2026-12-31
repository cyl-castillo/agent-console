use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    pub path: String,
    pub name: String,
    pub last_opened_ms: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct RecentsFile {
    #[serde(default)]
    entries: Vec<RecentProject>,
}

const MAX_RECENT: usize = 12;

fn config_dir() -> AppResult<PathBuf> {
    let dir = dirs::config_dir()
        .ok_or_else(|| AppError::Other("no config dir".into()))?
        .join("agent-console");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn recents_path() -> AppResult<PathBuf> {
    Ok(config_dir()?.join("recents.json"))
}

pub fn load() -> Vec<RecentProject> {
    let Ok(path) = recents_path() else {
        return Vec::new();
    };
    let Ok(txt) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    let file: RecentsFile = serde_json::from_str(&txt).unwrap_or_default();
    // Drop entries whose folder no longer exists.
    file.entries
        .into_iter()
        .filter(|e| Path::new(&e.path).is_dir())
        .collect()
}

pub fn remember(path: &Path) -> AppResult<()> {
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.display().to_string());
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let entry = RecentProject {
        path: path.display().to_string(),
        name,
        last_opened_ms: now,
    };

    let mut entries = load();
    entries.retain(|e| e.path != entry.path);
    entries.insert(0, entry);
    if entries.len() > MAX_RECENT {
        entries.truncate(MAX_RECENT);
    }
    let file = RecentsFile { entries };
    let json = serde_json::to_string_pretty(&file)
        .map_err(|e| AppError::Other(format!("serialize: {e}")))?;
    crate::services::persistence::write_atomic(&recents_path()?, json.as_bytes())?;
    Ok(())
}

pub fn last() -> Option<RecentProject> {
    load().into_iter().next()
}

pub fn forget(path: &str) -> AppResult<()> {
    let mut entries = load();
    entries.retain(|e| e.path != path);
    let file = RecentsFile { entries };
    let json = serde_json::to_string_pretty(&file)
        .map_err(|e| AppError::Other(format!("serialize: {e}")))?;
    crate::services::persistence::write_atomic(&recents_path()?, json.as_bytes())?;
    Ok(())
}

// Linux only: `dirs::config_dir` reads `XDG_CONFIG_HOME` there and nowhere
// else, so on the other platforms these tests would write to the
// developer's real recents file.
#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    /// A fresh config dir for the recents file.
    fn isolated_config_dir() -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("ac-recents-test-{}-{}", std::process::id(), nanos));
        fs::create_dir_all(&base).unwrap();
        std::env::set_var("XDG_CONFIG_HOME", &base);
        base
    }

    fn project(base: &Path, name: &str) -> PathBuf {
        let dir = base.join("projects").join(name);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// One test fn on purpose: it mutates the process-global `XDG_CONFIG_HOME`.
    #[test]
    fn recents_are_ordered_deduplicated_capped_and_survive_a_bad_file() {
        let _env = crate::test_support::lock_env();
        let prev = std::env::var_os("XDG_CONFIG_HOME");
        let base = isolated_config_dir();
        let file = base.join("agent-console").join("recents.json");

        // No file yet: nothing remembered, and no last project.
        assert!(load().is_empty());
        assert!(last().is_none());

        // The newest is first, and the name is the folder's own name.
        let alpha = project(&base, "alpha");
        let beta = project(&base, "beta");
        remember(&alpha).unwrap();
        remember(&beta).unwrap();
        let entries = load();
        let names: Vec<&str> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["beta", "alpha"]);
        assert_eq!(entries[0].path, beta.display().to_string());
        assert!(entries[0].last_opened_ms > 0);
        assert_eq!(last().unwrap().name, "beta");

        // The file on disk uses the camelCase shape the frontend reads.
        let raw: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert!(raw["entries"][0]["lastOpenedMs"].is_u64());
        assert!(raw["entries"][0].get("last_opened_ms").is_none());

        // Opening a known project again moves it to the front, once.
        remember(&alpha).unwrap();
        let names: Vec<String> = load().into_iter().map(|e| e.name).collect();
        assert_eq!(names, ["alpha", "beta"]);

        // Forgetting one path leaves the others; an unknown path is a no-op.
        forget(&alpha.display().to_string()).unwrap();
        forget("/no/such/project").unwrap();
        let names: Vec<String> = load().into_iter().map(|e| e.name).collect();
        assert_eq!(names, ["beta"]);

        // A folder deleted since it was opened is not offered again.
        let gone = project(&base, "gone");
        remember(&gone).unwrap();
        assert_eq!(last().unwrap().name, "gone");
        fs::remove_dir_all(&gone).unwrap();
        let names: Vec<String> = load().into_iter().map(|e| e.name).collect();
        assert_eq!(names, ["beta"]);

        // The list keeps the most recent MAX_RECENT and drops the oldest.
        for i in 0..MAX_RECENT + 3 {
            remember(&project(&base, &format!("p{i:02}"))).unwrap();
        }
        let entries = load();
        assert_eq!(entries.len(), MAX_RECENT);
        assert_eq!(entries[0].name, format!("p{:02}", MAX_RECENT + 2));
        assert_eq!(entries[MAX_RECENT - 1].name, "p03");
        assert!(entries.iter().all(|e| e.name != "beta"));

        // A corrupt file reads as empty instead of failing, and the next
        // open writes a valid file again.
        fs::write(&file, b"{ not json").unwrap();
        assert!(load().is_empty());
        assert!(last().is_none());
        remember(&beta).unwrap();
        let names: Vec<String> = load().into_iter().map(|e| e.name).collect();
        assert_eq!(names, ["beta"]);

        // A file from a version with no `entries` key is also tolerated.
        fs::write(&file, b"{}").unwrap();
        assert!(load().is_empty());

        match prev {
            Some(v) => std::env::set_var("XDG_CONFIG_HOME", v),
            None => std::env::remove_var("XDG_CONFIG_HOME"),
        }
        let _ = fs::remove_dir_all(&base);
    }
}
