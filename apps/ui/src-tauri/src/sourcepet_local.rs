//! Desktop-local SourcePet capability bridge.
//!
//! One long-lived sidecar per desktop process exposes only the deterministic local pet and
//! external-source operations. Every open window shares that process, so polling or multiple
//! windows do not spawn competing writers for the same state/outbox. Requests are correlated by
//! id and validated against an explicit allowlist before touching the child.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

const SIDECAR_FILENAME: &str = env!("HAPPIER_SOURCEPET_LOCAL_SIDECAR_FILENAME");
const MAX_REQUEST_PAYLOAD_BYTES: usize = 256 * 1024;

/// Methods available to the main window: settings, pet library management, source
/// configuration and the background notification consumer.
const MAIN_ALLOWED_METHODS: &[&str] = &[
    "pets.discoverPackages",
    "pets.validatePackage",
    "pets.importLocalPackage",
    "pets.forgetLocalPackage",
    "pets.inspectLocalDirectory",
    "pets.readPreviewAsset",
    "pets.prepareAccountImport",
    "externalSources.getSnapshot",
    "externalSources.openSession",
    "externalSources.markRead",
    "externalSources.manualEnd",
    "externalSources.clearManualEnd",
    "externalSources.getDiagnostics",
    "externalSources.exportDiagnostics",
    "externalSources.listBackups",
    "externalSources.restoreBackup",
    "externalSources.saveNotifications",
    "externalSources.takeNotices",
    "externalSources.saveSources",
    "externalSources.saveSourceInbox",
    "externalSources.saveStaleAfter",
    "externalSources.saveSourceProfile",
    "externalSources.setAlias",
    "externalSources.checkSource",
    "externalSources.setLaunchApp",
    "externalSources.verifyLaunchApp",
    "externalSources.prepareSessionJump",
    "externalSources.confirmSessionJump",
    "externalSources.exportSourceConfig",
    "externalSources.previewLegacyMigration",
    "externalSources.applyLegacyMigration",
    "externalSources.getLegacyMigrationState",
    "externalSources.rollbackLegacyMigration",
    "externalSources.migrateLegacyHookConfig",
    "localChat.getSnapshot",
    "localChat.checkProvider",
    "localChat.saveProviderConfig",
    "localChat.createSession",
    "localChat.sendMessage",
    "localChat.previewHandoff",
    "localChat.cancel",
    "localChat.respondPermission",
    "localChat.markRead",
];

/// The overlay window only renders the configured pet sprite and opens/acknowledges
/// source capsules. It cannot manage the pet library or source configuration.
const PET_OVERLAY_ALLOWED_METHODS: &[&str] = &[
    "pets.readPreviewAsset",
    "externalSources.openSession",
    "externalSources.markRead",
];

fn method_allowed_for_window(window_label: &str, method: &str) -> bool {
    match window_label {
        "main" => MAIN_ALLOWED_METHODS.contains(&method),
        "pet_overlay" => PET_OVERLAY_ALLOWED_METHODS.contains(&method),
        _ => false,
    }
}


fn emit_local_chat_event_to_main<R: Runtime>(app_handle: &AppHandle<R>, payload: Value) {
    let _ = app_handle.emit_to("main", "desktop-local-chat-event", payload);
}

type PendingSender = tokio::sync::oneshot::Sender<Result<Value, String>>;

struct RunningProcess {
    child: Child,
    stdin: Option<ChildStdin>,
    pending: Arc<Mutex<HashMap<u64, PendingSender>>>,
    next_id: u64,
}

fn terminate_owned_process_tree(process: &mut RunningProcess) {
    #[cfg(unix)]
    {
        // The sidecar is spawned as its own process-group leader, so an unresponsive helper can
        // be released together with any provider children it owns without matching process names.
        let pid = process.child.id() as libc::pid_t;
        if pid > 0 {
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
        }
    }
    let _ = process.child.kill();
    let _ = process.child.wait();
}

impl Drop for RunningProcess {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            terminate_owned_process_tree(self);
        }
        if let Ok(mut pending) = self.pending.lock() {
            for (_, sender) in pending.drain() {
                let _ = sender.send(Err("Local source service stopped.".to_string()));
            }
        }
    }
}

#[derive(Default)]
pub struct DesktopLocalSourcePetState {
    process: Mutex<Option<RunningProcess>>,
}

fn has_gzip_header(bytes: &[u8]) -> bool {
    bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b
}

fn resolve_sidecar_candidate(source_path: &std::path::Path) -> Result<PathBuf, String> {
    let bytes = std::fs::read(source_path).map_err(|error| error.to_string())?;
    if !has_gzip_header(&bytes) {
        return std::fs::canonicalize(source_path).map_err(|error| error.to_string());
    }
    Err(format!(
        "Local source sidecar must not be compressed at runtime: {}",
        source_path.display()
    ))
}

fn resolve_sidecar_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let base_filename = if SIDECAR_FILENAME.ends_with(".exe") {
        "sourcepet-local-sidecar.exe"
    } else {
        "sourcepet-local-sidecar"
    };
    let mut candidates = Vec::new();
    if cfg!(debug_assertions) {
        let checkout = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        candidates.push(checkout.join("binaries").join(SIDECAR_FILENAME));
        candidates.push(checkout.join("binaries").join(base_filename));
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join(SIDECAR_FILENAME));
        candidates.push(resource_dir.join(base_filename));
        candidates.push(resource_dir.join("binaries").join(SIDECAR_FILENAME));
        candidates.push(resource_dir.join("binaries").join(base_filename));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join(SIDECAR_FILENAME));
            candidates.push(exe_dir.join(base_filename));
            candidates.push(exe_dir.join("../Resources").join(SIDECAR_FILENAME));
            candidates.push(exe_dir.join("../Resources").join(base_filename));
        }
    }
    for candidate in &candidates {
        if candidate.is_file() {
            return resolve_sidecar_candidate(candidate);
        }
    }
    Err("Unable to resolve the bundled local source sidecar.".to_string())
}

fn spawn_sidecar<R: Runtime>(app: &AppHandle<R>) -> Result<RunningProcess, String> {
    let sidecar_path = resolve_sidecar_path(app)?;
    let mut command = crate::background_command::background_command(&sidecar_path);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Failed to start local source service: {error}"))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Failed to open local source service stdin.".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to open local source service stdout.".to_string())?;
    let pending: Arc<Mutex<HashMap<u64, PendingSender>>> = Arc::new(Mutex::new(HashMap::new()));
    let reader_pending = pending.clone();
    let app_handle = app.clone();
    thread::Builder::new()
        .name("sourcepet-local-sidecar-reader".to_string())
        .spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(line) = line else { break };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                if let Some(event_name) = value.get("event").and_then(Value::as_str) {
                    if event_name == "localChat" {
                        if let Some(payload) = value.get("payload") {
                            // Local chat payloads are private to the trusted main window. Never
                            // broadcast them to the pet overlay or any other window.
                            emit_local_chat_event_to_main(&app_handle, payload.clone());
                        }
                    }
                    continue;
                }
                let Some(id) = value.get("id").and_then(Value::as_u64) else {
                    continue;
                };
                let sender = reader_pending
                    .lock()
                    .ok()
                    .and_then(|mut map| map.remove(&id));
                let Some(sender) = sender else { continue };
                let outcome = if value.get("ok").and_then(Value::as_bool) == Some(true) {
                    Ok(value.get("result").cloned().unwrap_or(Value::Null))
                } else {
                    let message = value
                        .get("error")
                        .and_then(|error| error.get("message"))
                        .and_then(Value::as_str)
                        .unwrap_or("Local source operation failed.")
                        .to_string();
                    Err(message)
                };
                let _ = sender.send(outcome);
            }
            if let Ok(mut pending) = reader_pending.lock() {
                for (_, sender) in pending.drain() {
                    let _ = sender.send(Err("Local source service stopped.".to_string()));
                }
            }
        })
        .map_err(|error| format!("Failed to start local source service reader: {error}"))?;
    crate::hidden_automation::record_lifecycle("sourcepet_local.sidecar_spawned", None);
    Ok(RunningProcess {
        child,
        stdin: Some(stdin),
        pending,
        next_id: 1,
    })
}

impl DesktopLocalSourcePetState {
    fn ensure_process<R: Runtime>(
        &self,
        app: &AppHandle<R>,
    ) -> Result<std::sync::MutexGuard<'_, Option<RunningProcess>>, String> {
        let mut guard = self
            .process
            .lock()
            .map_err(|_| "Local source service state is unavailable.".to_string())?;
        let needs_spawn = match guard.as_mut() {
            Some(process) => !matches!(process.child.try_wait(), Ok(None)),
            None => true,
        };
        if needs_spawn {
            *guard = Some(spawn_sidecar(app)?);
        }
        Ok(guard)
    }

    async fn request<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        method: &str,
        payload: Value,
    ) -> Result<Value, String> {
        let (receiver, id) = {
            let mut guard = self.ensure_process(app)?;
            let process = guard
                .as_mut()
                .ok_or_else(|| "Local source service is unavailable.".to_string())?;
            let id = process.next_id;
            process.next_id = process.next_id.saturating_add(1);
            let (sender, receiver) = tokio::sync::oneshot::channel();
            process
                .pending
                .lock()
                .map_err(|_| "Local source service queue is unavailable.".to_string())?
                .insert(id, sender);
            let request = json!({
                "id": id,
                "method": method,
                "payload": payload,
            });
            let line = format!(
                "{}\n",
                serde_json::to_string(&request)
                    .map_err(|_| "Local source request could not be encoded.".to_string())?
            );
            let write_result = match process.stdin.as_mut() {
                Some(stdin) => stdin
                    .write_all(line.as_bytes())
                    .and_then(|_| stdin.flush()),
                None => Err(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    "stdin already closed",
                )),
            };
            if let Err(error) = write_result {
                if let Ok(mut pending) = process.pending.lock() {
                    pending.remove(&id);
                }
                *guard = None;
                return Err(format!("Local source service write failed: {error}"));
            }
            (receiver, id)
        };
        let _ = id;
        match receiver.await {
            Ok(outcome) => outcome,
            Err(_) => Err("Local source service closed the request.".to_string()),
        }
    }
}

#[tauri::command]
pub async fn desktop_sourcepet_local_request<R: Runtime>(
    app: AppHandle<R>,
    window: tauri::Window<R>,
    state: State<'_, DesktopLocalSourcePetState>,
    method: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    if !matches!(window.label(), "main" | "pet_overlay") {
        return Err("Local source operations are not available in this window.".to_string());
    }
    if !method_allowed_for_window(window.label(), method.as_str()) {
        return Err("Unsupported local source operation.".to_string());
    }
    let payload = payload.unwrap_or(Value::Null);
    let serialized = serde_json::to_vec(&payload)
        .map_err(|_| "Local source request payload could not be encoded.".to_string())?;
    if serialized.len() > MAX_REQUEST_PAYLOAD_BYTES {
        return Err("Local source request payload is too large.".to_string());
    }
    state.request(&app, &method, payload).await
}

/// Explicit local app quit releases only this program's own sidecar process. Close stdin first so
/// the sidecar can dispose local chat backends/provider children gracefully; escalate to a kill
/// only if it does not exit within the bounded grace period.
pub fn shutdown<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<DesktopLocalSourcePetState>() {
        if let Ok(mut guard) = state.process.lock() {
            if let Some(mut process) = guard.take() {
                process.stdin.take();
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
                let mut exited = false;
                loop {
                    match process.child.try_wait() {
                        Ok(Some(_)) => {
                            exited = true;
                            break;
                        }
                        Ok(None) if std::time::Instant::now() < deadline => {
                            std::thread::sleep(std::time::Duration::from_millis(20));
                        }
                        _ => break,
                    }
                }
                if !exited {
                    terminate_owned_process_tree(&mut process);
                }
                if let Ok(mut pending) = process.pending.lock() {
                    for (_, sender) in pending.drain() {
                        let _ = sender.send(Err("Local source service stopped.".to_string()));
                    }
                }
                crate::hidden_automation::record_lifecycle("sourcepet_local.stopped", None);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_contains_only_deterministic_local_operations() {
        assert!(method_allowed_for_window("main", "pets.importLocalPackage"));
        assert!(method_allowed_for_window("main", "externalSources.takeNotices"));
        assert!(method_allowed_for_window("main", "externalSources.exportDiagnostics"));
        assert!(method_allowed_for_window("main", "localChat.sendMessage"));
        assert!(method_allowed_for_window("main", "localChat.respondPermission"));
        assert!(method_allowed_for_window("main", "localChat.previewHandoff"));
        assert!(!method_allowed_for_window("main", "pets.importAccountPackage"));
        assert!(!method_allowed_for_window("main", "system.exec"));
        assert!(!method_allowed_for_window("unknown", "externalSources.getSnapshot"));
    }

    #[test]
    fn local_chat_events_are_directed_only_to_the_main_window() {
        let source_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("sourcepet_local.rs");
        let source = std::fs::read_to_string(&source_path)
            .unwrap_or_else(|error| panic!("failed to read sourcepet_local.rs: {error}"));
        assert!(source.contains("emit_local_chat_event_to_main(&app_handle, payload.clone())"));
        assert!(source.contains("emit_to(\"main\", \"desktop-local-chat-event\", payload)"));
        assert!(!source.contains(".emit(\"desktop-local-chat-event\""));
    }

    #[test]
    fn pet_overlay_cannot_manage_sources_or_the_pet_library() {
        assert!(method_allowed_for_window("pet_overlay", "pets.readPreviewAsset"));
        assert!(method_allowed_for_window("pet_overlay", "externalSources.openSession"));
        assert!(method_allowed_for_window("pet_overlay", "externalSources.markRead"));
        for denied in [
            "pets.discoverPackages",
            "pets.validatePackage",
            "pets.importLocalPackage",
            "pets.forgetLocalPackage",
            "pets.inspectLocalDirectory",
            "pets.prepareAccountImport",
            "externalSources.getSnapshot",
            "externalSources.manualEnd",
            "externalSources.clearManualEnd",
            "externalSources.getDiagnostics",
            "externalSources.exportDiagnostics",
            "externalSources.listBackups",
            "externalSources.restoreBackup",
            "externalSources.saveNotifications",
            "externalSources.takeNotices",
            "externalSources.saveSources",
            "externalSources.saveSourceInbox",
            "externalSources.saveStaleAfter",
            "externalSources.saveSourceProfile",
            "externalSources.setAlias",
            "externalSources.checkSource",
            "externalSources.setLaunchApp",
            "externalSources.verifyLaunchApp",
            "externalSources.prepareSessionJump",
            "externalSources.confirmSessionJump",
            "externalSources.exportSourceConfig",
            "externalSources.previewLegacyMigration",
            "externalSources.applyLegacyMigration",
            "externalSources.getLegacyMigrationState",
            "externalSources.rollbackLegacyMigration",
            "externalSources.migrateLegacyHookConfig",
            "localChat.getSnapshot",
            "localChat.checkProvider",
            "localChat.saveProviderConfig",
            "localChat.createSession",
            "localChat.sendMessage",
            "localChat.previewHandoff",
            "localChat.cancel",
            "localChat.respondPermission",
            "localChat.markRead",
        ] {
            assert!(!method_allowed_for_window("pet_overlay", denied), "{denied}");
        }
    }
}
