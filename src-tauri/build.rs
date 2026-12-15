use std::env;

const BUILD_COMMIT_ENV: &str = "FILAMENT_MANAGER_BUILD_COMMIT";
const BUILD_TARGET_ENV: &str = "FILAMENT_MANAGER_BUILD_TARGET";
const DISTRIBUTION_CHANNEL_ENV: &str = "FILAMENT_MANAGER_DISTRIBUTION_CHANNEL";
const UPDATE_METADATA_URL_ENV: &str = "FILAMENT_MANAGER_UPDATE_METADATA_URL";

fn sanitized_build_commit() -> String {
    [env::var(BUILD_COMMIT_ENV).ok(), env::var("GITHUB_SHA").ok()]
        .into_iter()
        .flatten()
        .map(|value| value.trim().to_ascii_lowercase())
        .find(|value| {
            (7..=64).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
        .unwrap_or_else(|| "unknown".to_string())
}

fn sanitized_identifier(value: Option<String>, fallback: &str) -> String {
    let Some(value) = value.map(|value| value.trim().to_string()) else {
        return fallback.to_string();
    };
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    {
        return fallback.to_string();
    }
    value
}

fn distribution_channel() -> String {
    if let Ok(value) = env::var(DISTRIBUTION_CHANNEL_ENV) {
        return sanitized_identifier(Some(value), "unknown");
    }
    if env::var("GITHUB_REF_TYPE").is_ok_and(|value| value == "tag") {
        return "github-release".to_string();
    }
    if env::var("GITHUB_ACTIONS").is_ok_and(|value| value == "true") {
        return "ci-artifact".to_string();
    }
    "development".to_string()
}

fn public_update_metadata_url() -> String {
    let value = env::var(UPDATE_METADATA_URL_ENV).unwrap_or_default();
    let value = value.trim();
    if value.is_empty()
        || value.len() > 2_048
        || value.chars().any(char::is_control)
        || !value.starts_with("https://")
    {
        return String::new();
    }
    value.to_string()
}

// A release or a paired local distribution can set a shared numeric build.
// Otherwise identify the source, including uncommitted UI changes. The number
// is opaque and must never determine protocol compatibility or update order.
fn build_number() -> String {
    use sha2::{Digest, Sha256};
    use std::{fs, path::Path};

    println!("cargo:rerun-if-env-changed=FILAMENT_MANAGER_BUILD_NUMBER");
    if let Ok(value) = env::var("FILAMENT_MANAGER_BUILD_NUMBER") {
        assert!(
            (1..=16).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_digit()),
            "FILAMENT_MANAGER_BUILD_NUMBER must have 1 to 16 digits"
        );
        return value;
    }

    fn feed(hash: &mut Sha256, path: &Path) {
        if path.is_dir() {
            let mut files: Vec<_> = fs::read_dir(path)
                .expect("build inputs")
                .map(|entry| entry.expect("build input").path())
                .filter(|p| !p.is_symlink())
                .collect();
            files.sort();
            for child in files {
                feed(hash, &child);
            }
        } else {
            let content = fs::read(path).expect("build source");
            hash.update(path.to_string_lossy().replace('\\', "/").as_bytes());
            hash.update((content.len() as u64).to_le_bytes());
            hash.update(content);
        }
    }

    let mut hash = Sha256::new();
    for input in [
        "../Cargo.lock",
        "../Cargo.toml",
        "../src",
        "Cargo.toml",
        "build.rs",
        "tauri.conf.json",
        "src",
        "companion_browser",
        "../ui/src",
        "../ui/package-lock.json",
    ] {
        println!("cargo:rerun-if-changed={input}");
        feed(&mut hash, Path::new(input));
    }
    // Twelve decimal digits are short enough for support conversations.
    let bytes = hash.finalize();
    let prefix = u64::from_le_bytes(bytes[..8].try_into().expect("SHA-256 prefix"));
    format!("{:012}", prefix % 1_000_000_000_000)
}

fn emit_build_metadata() {
    println!(
        "cargo:rustc-env=FILAMENT_MANAGER_BUILD_NUMBER={}",
        build_number()
    );
    for variable in [
        BUILD_COMMIT_ENV,
        BUILD_TARGET_ENV,
        DISTRIBUTION_CHANNEL_ENV,
        UPDATE_METADATA_URL_ENV,
        "GITHUB_ACTIONS",
        "GITHUB_REF_TYPE",
        "GITHUB_SHA",
        "TARGET",
    ] {
        println!("cargo:rerun-if-env-changed={variable}");
    }

    let target = sanitized_identifier(
        env::var(BUILD_TARGET_ENV)
            .ok()
            .or_else(|| env::var("TARGET").ok()),
        "unknown",
    );
    println!(
        "cargo:rustc-env=FILAMENT_MANAGER_BUILD_COMMIT={}",
        sanitized_build_commit()
    );
    println!("cargo:rustc-env=FILAMENT_MANAGER_BUILD_TARGET={target}");
    println!(
        "cargo:rustc-env=FILAMENT_MANAGER_DISTRIBUTION_CHANNEL={}",
        distribution_channel()
    );
    println!(
        "cargo:rustc-env=FILAMENT_MANAGER_UPDATE_METADATA_URL={}",
        public_update_metadata_url()
    );
}

fn build_macos_login_helper() -> std::io::Result<()> {
    use std::{fs, path::PathBuf, process::Command};

    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return Ok(());
    }
    let target = env::var("TARGET").expect("Cargo must provide TARGET");
    let architecture = match target.as_str() {
        "aarch64-apple-darwin" => "arm64",
        "x86_64-apple-darwin" => "x86_64",
        _ => {
            return Err(std::io::Error::other(
                "Unsupported macOS login helper target",
            ))
        }
    };
    let manifest = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let source = manifest.join("macos/filament-manager-login-helper.m");
    println!("cargo:rerun-if-changed={}", source.display());
    for variable in ["DEVELOPER_DIR", "SDKROOT", "TARGET"] {
        println!("cargo:rerun-if-env-changed={variable}");
    }
    let directory = manifest.join("target/macos-login-helper");
    fs::create_dir_all(&directory)?;
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(std::io::Error::other)?
        .as_nanos();
    let temporary = directory.join(format!(".build-{}-{nonce}", std::process::id()));
    fs::create_dir(&temporary)?;
    let result = (|| {
        let candidate = temporary.join("filament-manager-login-helper");
        let status = Command::new("/usr/bin/xcrun")
            .args([
                "--sdk",
                "macosx",
                "clang",
                "-arch",
                architecture,
                "-mmacosx-version-min=11.0",
                "-O2",
                "-g0",
                "-fobjc-arc",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-Wunguarded-availability",
                "-framework",
                "Foundation",
                "-framework",
                "AppKit",
            ])
            .arg(&source)
            .arg("-o")
            .arg(&candidate)
            .status()?;
        if !status.success() {
            return Err(std::io::Error::other(
                "macOS login helper compilation failed",
            ));
        }
        let destination = directory.join(format!("filament-manager-login-helper-{target}"));
        if fs::symlink_metadata(&destination).is_ok_and(|metadata| !metadata.is_file()) {
            return Err(std::io::Error::other(
                "Expected a regular login helper output",
            ));
        }
        // Keep an unchanged sidecar's mtime: tauri-build watches this file.
        if fs::read(&destination).ok() != Some(fs::read(&candidate)?) {
            fs::rename(&candidate, &destination)?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if fs::metadata(&destination)?.permissions().mode() & 0o777 != 0o755 {
                fs::set_permissions(&destination, fs::Permissions::from_mode(0o755))?;
            }
        }
        Ok(())
    })();
    let cleanup = fs::remove_dir_all(temporary);
    result.and(cleanup)
}

fn main() {
    emit_build_metadata();
    build_macos_login_helper().expect("failed to prepare the macOS login helper");
    tauri_build::build()
}
