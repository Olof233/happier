use std::env;
use std::fs;
use std::path::PathBuf;

#[path = "build_support.rs"]
mod build_support;

use build_support::{
    resolve_sidecar_update_action, SidecarSnapshot, SidecarUpdateAction, APP_TAURI_COMMANDS,
};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use tauri_build::{AppManifest, Attributes};

fn is_truthy_env(name: &str) -> bool {
    env::var(name)
        .map(|value| {
            let value = value.trim();
            value == "1" || value.eq_ignore_ascii_case("true") || value.eq_ignore_ascii_case("yes")
        })
        .unwrap_or(false)
}

fn build_macos_notification_bridge() {
    if env::var("CARGO_CFG_TARGET_OS").ok().as_deref() != Some("macos") {
        return;
    }
    println!("cargo:rerun-if-changed=native/macos_notifications.m");
    cc::Build::new()
        .file("native/macos_notifications.m")
        .flag("-fobjc-arc")
        .flag("-fmodules")
        .compile("happier_macos_notifications");
    println!("cargo:rustc-link-lib=framework=UserNotifications");
    println!("cargo:rustc-link-lib=framework=Foundation");
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=build_support.rs");
    println!("cargo:rerun-if-env-changed=TARGET");
    println!("cargo:rerun-if-env-changed=HAPPIER_SOURCEPET_LOCAL_SIDECAR_SOURCE");
    build_macos_notification_bridge();

    if is_truthy_env("HAPPIER_SKIP_HSETUP_SIDECAR_BUILD") {
        // Local desktop bundles only the local source sidecar. Keep the existing test flag as a
        // no-op-compatible switch for the local sidecar stub too.
        if let Err(error) = ensure_sourcepet_local_sidecar_stub() {
            panic!("failed to create bundled local source sidecar stub: {error}");
        }
        println!(
            "cargo:warning=Using the local source sidecar stub (HAPPIER_SKIP_HSETUP_SIDECAR_BUILD=1)."
        );
    } else {
        build_sourcepet_local_sidecar().expect("failed to build bundled local source sidecar");
    }
    tauri_build::try_build(
        Attributes::new().app_manifest(AppManifest::new().commands(APP_TAURI_COMMANDS)),
    )
    .expect("failed to build tauri app ACLs")
}

fn ensure_sourcepet_local_sidecar_stub() -> Result<(), String> {
    let manifest_dir =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").map_err(|error| error.to_string())?);
    let target = env::var("TARGET").map_err(|error| error.to_string())?;
    let filename = if target.contains("windows") {
        format!("sourcepet-local-sidecar-{target}.exe")
    } else {
        format!("sourcepet-local-sidecar-{target}")
    };
    let binaries_dir = manifest_dir.join("binaries");
    fs::create_dir_all(&binaries_dir).map_err(|error| error.to_string())?;
    let output_path = binaries_dir.join(&filename);
    if !output_path.is_file() {
        #[cfg(windows)]
        let bytes = b"@echo off\r\nexit /b 1\r\n".to_vec();
        #[cfg(not(windows))]
        let bytes = b"#!/bin/sh\nexit 1\n".to_vec();
        fs::write(&output_path, bytes).map_err(|error| error.to_string())?;
        #[cfg(unix)]
        {
            fs::set_permissions(&output_path, fs::Permissions::from_mode(0o755))
                .map_err(|error| error.to_string())?;
        }
    }
    println!("cargo:rustc-env=HAPPIER_SOURCEPET_LOCAL_SIDECAR_FILENAME={filename}");
    Ok(())
}

fn copy_sidecar_with_snapshot(
    source_path: &PathBuf,
    output_path: &PathBuf,
    source_snapshot: &SidecarSnapshot,
) -> Result<(), String> {
    let destination_snapshot = if output_path.is_file() {
        Some(SidecarSnapshot::from_path(output_path).map_err(|error| error.to_string())?)
    } else {
        None
    };
    match resolve_sidecar_update_action(source_snapshot, destination_snapshot.as_ref()) {
        SidecarUpdateAction::Noop => {}
        SidecarUpdateAction::Copy => {
            fs::copy(source_path, output_path).map_err(|error| error.to_string())?;
        }
        SidecarUpdateAction::PermissionsOnly => {
            #[cfg(unix)]
            {
                if let Some(mode) = source_snapshot.unix_mode {
                    fs::set_permissions(output_path, fs::Permissions::from_mode(mode))
                        .map_err(|error| error.to_string())?;
                }
            }
        }
        SidecarUpdateAction::CopyAndPermissions => {
            fs::copy(source_path, output_path).map_err(|error| error.to_string())?;
            #[cfg(unix)]
            {
                if let Some(mode) = source_snapshot.unix_mode {
                    fs::set_permissions(output_path, fs::Permissions::from_mode(mode))
                        .map_err(|error| error.to_string())?;
                }
            }
        }
    }
    Ok(())
}

fn build_sourcepet_local_sidecar() -> Result<(), String> {
    let manifest_dir =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").map_err(|error| error.to_string())?);
    let target = env::var("TARGET").map_err(|error| error.to_string())?;
    let filename = if target.contains("windows") {
        format!("sourcepet-local-sidecar-{target}.exe")
    } else {
        format!("sourcepet-local-sidecar-{target}")
    };
    let binaries_dir = manifest_dir.join("binaries");
    let output_path = binaries_dir.join(&filename);
    let source_filename = if target.contains("windows") {
        "sourcepet-local-sidecar.exe"
    } else {
        "sourcepet-local-sidecar"
    };
    let default_source_path = manifest_dir
        .join("..")
        .join("..")
        .join("cli")
        .join("dist-bin")
        .join(source_filename);
    let source_path = env::var("HAPPIER_SOURCEPET_LOCAL_SIDECAR_SOURCE")
        .map(PathBuf::from)
        .unwrap_or(default_source_path);
    fs::create_dir_all(&binaries_dir).map_err(|error| error.to_string())?;
    println!("cargo:rerun-if-changed={}", source_path.display());
    if !source_path.is_file() {
        return Err(format!(
            "local source sidecar binary not found at {}. Build it first: node apps/cli/scripts/buildSourcepetLocalSidecar.mjs",
            source_path.display()
        ));
    }
    let source_snapshot =
        SidecarSnapshot::from_path(&source_path).map_err(|error| error.to_string())?;
    copy_sidecar_with_snapshot(&source_path, &output_path, &source_snapshot)?;
    println!("cargo:rustc-env=HAPPIER_SOURCEPET_LOCAL_SIDECAR_FILENAME={filename}");
    Ok(())
}
