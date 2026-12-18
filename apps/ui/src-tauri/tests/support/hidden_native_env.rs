#![allow(dead_code)]

use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

pub struct HiddenNativeEnv {
    _tempdir: tempfile::TempDir,
    pub root: PathBuf,
    pub home: PathBuf,
    pub tmp: PathBuf,
    pub audit_file: PathBuf,
}

pub struct HiddenAuditSummary {
    pub events: Vec<Value>,
    pub intents: Vec<Value>,
    pub snapshots: Vec<Value>,
}

pub fn create(label: &str) -> HiddenNativeEnv {
    let tempdir = tempfile::Builder::new()
        .prefix(label)
        .tempdir()
        .expect("create isolated native test root");
    let base = tempdir.path().to_path_buf();
    let root = base.join("sourcepet");
    let home = base.join("home");
    let tmp = base.join("tmp");
    let audit_file = root.join("hidden-tauri-audit.jsonl");
    for dir in [
        root.clone(),
        root.join("codex"),
        root.join("claude"),
        root.join("claude-desktop"),
        root.join("claude-cowork"),
        home.join("Library/Application Support"),
        home.join("Library/Caches"),
        home.join("Library/Logs"),
        home.join("Library/Preferences"),
        home.join("Library/Saved Application State"),
        home.join("Library/WebKit"),
        tmp.clone(),
    ] {
        fs::create_dir_all(&dir).expect("create isolated native test directory");
    }
    HiddenNativeEnv {
        _tempdir: tempdir,
        root,
        home,
        tmp,
        audit_file,
    }
}

impl HiddenNativeEnv {
    pub fn configure_command(&self, command: &mut Command) {
        let inherited_sensitive_keys: Vec<_> = std::env::vars_os()
            .map(|(key, _)| key)
            .filter(|key| {
                let upper = key.to_string_lossy().to_ascii_uppercase();
                upper.starts_with("SOURCEPET_") || upper.starts_with("HAPPIER_")
            })
            .collect();
        for key in inherited_sensitive_keys {
            command.env_remove(key);
        }
        command
            .env("SOURCEPET_DATA_ROOT", &self.root)
            .env("HAPPIER_TAURI_HIDDEN_AUDIT_FILE", &self.audit_file)
            .env("HOME", &self.home)
            .env("CFFIXED_USER_HOME", &self.home)
            .env("TMPDIR", &self.tmp)
            .env("XDG_CONFIG_HOME", self.root.join("xdg-config"))
            .env("XDG_DATA_HOME", self.root.join("xdg-data"))
            .env("XDG_CACHE_HOME", self.root.join("xdg-cache"))
            .env("SOURCEPET_CODEX_HOME", self.root.join("codex"))
            .env("SOURCEPET_CLAUDE_HOME", self.root.join("claude"))
            .env(
                "SOURCEPET_CLAUDE_DESKTOP_SESSIONS",
                self.root.join("claude-desktop"),
            )
            .env(
                "SOURCEPET_CLAUDE_COWORK_SESSIONS",
                self.root.join("claude-cowork"),
            );
        #[cfg(target_os = "windows")]
        {
            command
                .env("USERPROFILE", self.root.join("windows/profile"))
                .env("APPDATA", self.root.join("windows/appdata/Roaming"))
                .env("LOCALAPPDATA", self.root.join("windows/appdata/Local"))
                .env("TEMP", &self.tmp)
                .env("TMP", &self.tmp)
                .env_remove("HOMEDRIVE")
                .env_remove("HOMEPATH");
        }
    }

    pub fn validate_audit(&self, require_started: bool) -> HiddenAuditSummary {
        let contents = fs::read_to_string(&self.audit_file).unwrap_or_else(|error| {
            panic!(
                "hidden native audit {} should exist: {error}",
                self.audit_file.display()
            )
        });
        let events: Vec<Value> = contents
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(|line| serde_json::from_str(line).expect("valid hidden audit JSON line"))
            .collect();

        let violations: Vec<&Value> = events
            .iter()
            .filter(|event| event.get("event").and_then(Value::as_str) == Some("violation"))
            .collect();
        assert!(
            violations.is_empty(),
            "automated native windows must stay hidden/unfocused/non-topmost: {violations:?}"
        );

        let assert_inspected_window = |window: &Value| {
            assert_eq!(
                window.get("inspected").and_then(Value::as_bool),
                Some(true),
                "window state must come from a real inspection: {window}"
            );
            for field in ["visible", "focused", "topmost"] {
                assert_eq!(
                    window.get(field).and_then(Value::as_bool),
                    Some(false),
                    "window must stay hidden/unfocused/non-topmost: {window}"
                );
            }
        };
        let mut snapshots = Vec::new();
        let mut intents = Vec::new();
        let mut started = false;
        for event in &events {
            match event.get("event").and_then(Value::as_str) {
                Some("intent") => intents.push(event.clone()),
                Some("lifecycle")
                    if event.get("action").and_then(Value::as_str) == Some("started") =>
                {
                    started = true;
                }
                Some("snapshot") => {
                    let windows = event
                        .pointer("/detail/windows")
                        .and_then(Value::as_array)
                        .expect("snapshot must include window list");
                    for window in windows {
                        assert_inspected_window(window);
                    }
                    snapshots.push(event.clone());
                }
                Some("window") => {
                    let window = event
                        .get("detail")
                        .expect("window event must include observed state");
                    assert_inspected_window(window);
                }
                _ => {}
            }
        }
        if require_started {
            assert!(
                started,
                "hidden native audit must include a started lifecycle event"
            );
        }
        HiddenAuditSummary {
            events,
            intents,
            snapshots,
        }
    }
}

pub fn assert_under(root: &Path, path: &Path) {
    assert!(
        path.starts_with(root),
        "path {} must stay inside isolated root {}",
        path.display(),
        root.display()
    );
}
