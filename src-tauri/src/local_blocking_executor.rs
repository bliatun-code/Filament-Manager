use std::sync::LazyLock;

use tokio::sync::Semaphore;

/// Enough for the pages that load several lists at once, without opening a
/// database connection per queued command.
const LOCAL_BLOCKING_CONCURRENCY_LIMIT: usize = 8;

static LOCAL_BLOCKING_PERMITS: LazyLock<Semaphore> =
    LazyLock::new(|| Semaphore::new(LOCAL_BLOCKING_CONCURRENCY_LIMIT));

/// Runs one local command away from the main thread.
///
/// Tauri runs synchronous commands on the main thread, where a wait for the
/// database, a lock or the credential store freezes the whole window. Requests
/// to a paired Host have their own pool, so a slow network never delays these.
pub(crate) async fn run_local_blocking<T, F>(task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    let _permit = LOCAL_BLOCKING_PERMITS
        .acquire()
        .await
        .map_err(|_| "Local work is temporarily unavailable.".to_string())?;
    tokio::task::spawn_blocking(task)
        .await
        // Do not expose panic payloads or executor internals to the frontend.
        .map_err(|_| "Local work failed.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::run_local_blocking;
    use std::sync::mpsc;
    use std::time::Duration;

    #[tokio::test(flavor = "current_thread")]
    async fn the_calling_thread_stays_free_while_the_work_waits() {
        let (release, wait) = mpsc::channel::<()>();
        let work = tokio::spawn(run_local_blocking(move || {
            wait.recv_timeout(Duration::from_secs(10))
                .map_err(|error| error.to_string())?;
            Ok(std::thread::current().id())
        }));
        // On this single thread, the release can only be sent if the work
        // above does not occupy it.
        tokio::task::yield_now().await;
        release.send(()).unwrap();
        assert_ne!(work.await.unwrap().unwrap(), std::thread::current().id());
    }

    #[tokio::test]
    async fn a_panic_becomes_an_error_without_details() {
        let error = run_local_blocking::<(), _>(|| panic!("private path"))
            .await
            .unwrap_err();
        assert_eq!(error, "Local work failed.");
    }

    /// Synchronous commands run on the main thread, so they may not wait for
    /// the database, the network, a lock or the credential store.
    #[test]
    fn only_known_quick_commands_run_on_the_main_thread() {
        const ALLOWED: [&str; 11] = [
            // Fixed answers.
            "delete_library_sync_host_bambu_live_integration",
            "get_app_build_info",
            "get_app_version",
            "save_library_sync_host_bambu_live_integration",
            // Window, tray and icon work, and handing a link to the system.
            "open_external_url",
            "prepare_desktop_visual_qa_window",
            "set_desktop_tray_menu_labels",
            "set_dock_icon_theme",
            "set_native_window_theme",
            "signal_desktop_visual_qa_readiness",
            "signal_desktop_visual_qa_theme",
        ];
        let mut found = Vec::new();
        let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for entry in std::fs::read_dir(source).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            // The packaged end-to-end builds are never shipped.
            if !name.ends_with(".rs") || name.starts_with("packaged_") {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for command in text.split("\n#[tauri::command]\n").skip(1) {
                let signature = command
                    .lines()
                    .find(|line| line.contains("fn "))
                    .expect("a command is followed by its function");
                if !signature.contains("async fn ") {
                    let name = signature.split("fn ").nth(1).unwrap();
                    found.push(name.split('(').next().unwrap().to_string());
                }
            }
        }
        found.sort();
        let mut allowed = ALLOWED.to_vec();
        allowed.sort();
        assert_eq!(found, allowed);
    }
}
