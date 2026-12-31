use crate::{
    bambu_live::{camera, plate_preview, rtsps, trusted_pin_from_config, PrinterObserver},
    bambu_live_authority::capture_bambu_live_poll_batch,
    bambu_live_observation::now_iso_string,
    companion_error::CompanionApiError,
    companion_http::require_allowed_host,
    companion_session::require_paired_desktop,
    companion_state::CompanionApiState,
    credential_store::{CredentialKey, CredentialStore},
    library_sync_blocking_executor::run_library_sync_blocking,
    library_sync_command_support::{
        library_sync_host_input, prepare_library_sync_host_write_for_generation,
    },
    library_sync_host_client::read_authenticated_host_json,
    library_sync_target_guard::{ensure_library_sync_target_current, LibrarySettingsReview},
    secure_credential_mutation::lock_secure_credential_mutation,
    state::AppState,
};
use axum::{
    extract::{Query, State},
    http::HeaderMap,
    Json,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum MediaKind {
    Camera,
    Plate,
    History,
    Usage,
}

impl MediaKind {
    fn allows_cursor(self, cursor: Option<&str>) -> bool {
        cursor.is_none_or(|s| matches!(self, Self::Camera) && rtsps::valid_cursor(s))
    }

    fn name(self) -> &'static str {
        match self {
            Self::Camera => "camera",
            Self::Plate => "plate",
            Self::History => "history",
            Self::Usage => "usage",
        }
    }
    fn mime(self) -> &'static str {
        match self {
            Self::Camera => "image/jpeg",
            Self::Plate | Self::History | Self::Usage => "image/png",
        }
    }
}

#[derive(Deserialize, Serialize)]
pub(crate) struct PrinterMedia {
    // Only the local capture authority may look in its own Downloads folder.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    cover: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    video: Option<rtsps::Video>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    plate: Option<crate::backend::bambu_print_plate::BambuPrintPlate>,
    status: String,
    data_url: Option<String>,
    captured_at: Option<String>,
    label: Option<String>,
}

impl PrinterMedia {
    fn valid_video(&self, kind: MediaKind, cursor: Option<&str>) -> bool {
        match &self.video {
            Some(video) => {
                matches!(kind, MediaKind::Camera)
                    && self.status == "ready"
                    && self.captured_at.is_some()
                    && self.plate.is_none()
                    && self.label.is_none()
                    && self.data_url.is_none()
                    && video.valid(cursor)
            }
            None => cursor.is_none() || self.status != "ready",
        }
    }

    fn empty(status: &str) -> Self {
        Self {
            cover: None,
            video: None,
            plate: None,
            status: status.into(),
            data_url: None,
            captured_at: None,
            label: None,
        }
    }
    fn image(kind: MediaKind, bytes: &[u8], timestamp: String, label: Option<String>) -> Self {
        Self {
            cover: None,
            video: None,
            plate: None,
            status: "ready".into(),
            data_url: Some(format!(
                "data:{};base64,{}",
                kind.mime(),
                STANDARD.encode(bytes)
            )),
            captured_at: Some(timestamp),
            label,
        }
    }
}

async fn fetch(
    db_path: String,
    credentials: CredentialStore,
    generation: u64,
    query: MediaQuery,
) -> Result<PrinterMedia, String> {
    fetch_from(db_path, credentials, generation, query, None).await
}

struct LocalCapture {
    downloads: Option<std::path::PathBuf>,
}

async fn fetch_from(
    db_path: String,
    credentials: CredentialStore,
    generation: u64,
    query: MediaQuery,
    local: Option<LocalCapture>,
) -> Result<PrinterMedia, String> {
    let MediaQuery {
        library_id,
        printer_id,
        kind,
        run_id,
        camera_cursor,
    } = query;
    let observer = run_library_sync_blocking(move || {
        let Some((authority, credentials, entries)) =
            capture_bambu_live_poll_batch(&db_path, &credentials)?
        else {
            return Err("Library target changed".into());
        };
        if authority.target_generation != generation || authority.library_id != library_id {
            return Err("Library target changed".into());
        }
        Ok(entries
            .into_iter()
            .find(|entry| {
                let c = &entry.config;
                entry.printer_id == printer_id
                    && c.enabled
                    && c.media_enabled
                    && crate::printer_settings_commands::tls_trust_state(c.tls_identity.as_ref())
                        == "TRUSTED"
                    && c.access_code_configured
                    && c.access_code_binding_id.is_some()
                    && c.printer_serial.as_deref().is_some_and(|serial| {
                        matches!(
                            trusted_pin_from_config(serial, c.tls_identity.as_ref()),
                            Ok(Some(_))
                        )
                    })
            })
            .map(|entry| PrinterObserver {
                db_path,
                credentials,
                authority,
                entry,
            }))
    })
    .await?;
    let Some(observer) = observer else {
        return Ok(PrinterMedia::empty("disabled"));
    };
    let result = match kind {
        MediaKind::Plate => match plate_preview::get_plate_preview(&observer).await {
            Ok(Some((png, timestamp, label))) => {
                PrinterMedia::image(kind, &png, timestamp, Some(label))
            }
            _ => PrinterMedia::empty("unavailable"),
        },
        MediaKind::Usage => {
            let id = run_id
                .filter(|id| !id.is_empty() && id.len() <= 512)
                .ok_or("Missing print")?;
            match Box::pin(crate::bambu_live::usage_recovery::preview(
                &observer,
                id.clone(),
            ))
            .await
            {
                Ok(Some(plate)) => PrinterMedia {
                    label: Some(id),
                    plate: Some(plate),
                    ..PrinterMedia::empty("ready")
                },
                _ => PrinterMedia::empty("unavailable"),
            }
        }
        MediaKind::History if run_id.is_some() => {
            let review = observer.clone();
            let id = run_id.unwrap_or_default();
            run_library_sync_blocking(move || {
                let saved = review
                    .with_media_binding(|db, _| {
                        let capture = local.is_some()
                            && db.project_capture_enabled().map_err(|e| e.to_string())?
                                == Some(true);
                        db.project_artwork(&review.entry.printer_id, &id, capture)
                            .map_err(|e| e.to_string())
                    })?
                    .flatten();
                let Some(mut saved) = saved else {
                    return Ok(PrinterMedia::empty("unavailable"));
                };
                // File I/O happens outside the database/credential lock. The
                // observer's media binding is checked again before delivery.
                let cover = local
                    .and_then(|origin| origin.downloads)
                    .zip(saved.makerworld.as_ref())
                    .and_then(|(folder, design)| {
                        crate::makerworld_cover::find_cover(&folder, design)
                    })
                    .map(|bytes| STANDARD.encode(bytes));
                // Only a small set of basename hints is needed to identify a model.
                saved.metadata.objects.truncate(16);
                for object in &mut saved.metadata.objects {
                    object.id = None;
                    object.name = object.name.take().and_then(|n| {
                        n.rsplit(['/', '\\'])
                            .next()
                            .filter(|v| v.len() <= 255 && !v.chars().any(char::is_control))
                            .map(str::to_owned)
                    });
                }
                Ok(PrinterMedia {
                    cover,
                    status: "ready".into(),
                    label: Some(id),
                    captured_at: Some(saved.captured_at),
                    data_url: saved
                        .picture
                        .map(|png| format!("data:image/png;base64,{}", STANDARD.encode(png))),
                    video: None,
                    plate: Some(saved.metadata),
                })
            })
            .await?
        }
        MediaKind::History => {
            let review = observer.clone();
            match run_library_sync_blocking(move || plate_preview::completed_picture(&review))
                .await?
            {
                Some((png, timestamp, run_id)) => {
                    PrinterMedia::image(kind, &png, timestamp, Some(run_id))
                }
                None => PrinterMedia::empty("unavailable"),
            }
        }
        MediaKind::Camera => {
            let review = observer.clone();
            let model = run_library_sync_blocking(move || {
                review.with_media_binding(|db, _| {
                    Ok(db
                        .list_printers()
                        .map_err(|e| e.to_string())?
                        .into_iter()
                        .find(|p| p.id == review.entry.printer_id)
                        .map(|p| p.model)
                        .unwrap_or_default())
                })
            })
            .await?;
            match model.as_deref() {
                None => PrinterMedia::empty("disabled"),
                Some(name) if rtsps::supported(name) => {
                    match Box::pin(rtsps::read(&observer, camera_cursor.as_deref())).await {
                        Ok((video, at)) => PrinterMedia {
                            video: Some(video),
                            captured_at: Some(at),
                            ..PrinterMedia::empty("ready")
                        },
                        Err(error) => PrinterMedia::empty(error.status()),
                    }
                }
                Some(name) if camera_cursor.is_none() && camera::supports_jpeg_camera(name) => {
                    match camera::read_camera(&observer).await {
                        Ok(jpeg) => PrinterMedia::image(kind, &jpeg, now_iso_string(), None),
                        Err(_) => PrinterMedia::empty("unavailable"),
                    }
                }
                _ => PrinterMedia::empty("unsupported"),
            }
        }
    };
    run_library_sync_blocking(move || {
        Ok(observer
            .with_media_binding(|db, config| {
                if result.video.is_some() && !rtsps::configured(db, &observer.entry.printer_id)? {
                    return Ok(PrinterMedia::empty("disabled"));
                }
                if result.video.is_some() || result.data_url.is_some() || result.plate.is_some() {
                    let key = CredentialKey::bambu_access_code(
                        &observer.entry.printer_id,
                        config
                            .access_code_binding_id
                            .as_deref()
                            .ok_or("Missing printer binding")?,
                    )
                    .map_err(|_| "Invalid printer binding")?;
                    if observer
                        .credentials
                        .get(&key)
                        .map_err(|_| "Credential store unavailable")?
                        .is_none()
                    {
                        return Ok(PrinterMedia::empty("disabled"));
                    }
                }
                Ok(result)
            })?
            .unwrap_or_else(|| PrinterMedia::empty("disabled")))
    })
    .await
}

#[derive(Deserialize)]
pub(crate) struct MediaQuery {
    camera_cursor: Option<String>,
    run_id: Option<String>,
    printer_id: String,
    kind: MediaKind,
    library_id: String,
}

// Use the handler's exact query decoder so escaped values, extra parameters
// and duplicate keys cannot move an ordinary library read to the video budget.
pub(crate) fn is_camera_query(uri: &axum::http::Uri) -> bool {
    Query::<MediaQuery>::try_from_uri(uri)
        .is_ok_and(|Query(query)| matches!(query.kind, MediaKind::Camera))
}

pub(crate) async fn handle_printer_media(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Query(query): Query<MediaQuery>,
) -> Result<Json<PrinterMedia>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    if !query.kind.allows_cursor(query.camera_cursor.as_deref()) {
        return Err(CompanionApiError::BadRequest(
            "Invalid camera cursor".into(),
        ));
    }
    let paired_only = matches!(query.kind, MediaKind::Camera | MediaKind::Usage);
    let before = paired_only.then(|| headers.clone());
    let library = state
        .run_blocking("printer media target", move |state| {
            state.with_authoritative_db(|db| {
                if let Some(headers) = before {
                    require_paired_desktop(&state.sessions, &state.db_path, &headers)?;
                }
                db.get_library_sync_page_status()
                    .map_err(CompanionApiError::from)
            })
        })
        .await?;
    if library.mode != "HOST" || query.library_id != library.library_id {
        return Err(CompanionApiError::Conflict);
    }
    let media = Box::pin(fetch(
        state.db_path.clone(),
        state.credentials.clone(),
        library.target_generation,
        query,
    ))
    .await
    .map_err(CompanionApiError::Internal)?;
    if paired_only && media.status == "ready" {
        // A camera or toolpath read can take several seconds. Pairing can
        // be revoked independently of the active library or printer binding.
        state
            .run_blocking("media pairing", move |state| {
                require_paired_desktop(&state.sessions, &state.db_path, &headers)
            })
            .await?;
    }
    Ok(Json(media))
}

#[tauri::command]
pub(crate) async fn get_project_capture(
    state: tauri::State<'_, AppState>,
    target: LibrarySettingsReview,
) -> Result<Option<bool>, String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        let _gate = lock_secure_credential_mutation()?;
        let status = target.check_under_gate(&state)?;
        if !matches!(status.mode.as_str(), "HOST" | "STANDALONE") {
            return Err("Only the library authority can configure capture".into());
        }
        crate::with_db(&state, |db| db.project_capture_enabled())
    })
    .await
}

#[tauri::command]
pub(crate) async fn set_project_capture(
    state: tauri::State<'_, AppState>,
    target: LibrarySettingsReview,
    enabled: bool,
) -> Result<(), String> {
    let state = state.inner().clone();
    run_library_sync_blocking(move || {
        let _gate = lock_secure_credential_mutation()?;
        let status = target.check_under_gate(&state)?;
        if !matches!(status.mode.as_str(), "HOST" | "STANDALONE") {
            return Err("Only the library authority can configure capture".into());
        }
        crate::with_db(&state, |db| db.set_project_capture(enabled))
    })
    .await
}

#[tauri::command]
pub(crate) async fn get_printer_media(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    printer_id: String,
    kind: MediaKind,
    target: LibrarySettingsReview,
    run_id: Option<String>,
    camera_cursor: Option<String>,
) -> Result<PrinterMedia, String> {
    if !kind.allows_cursor(camera_cursor.as_deref()) {
        return Err("Invalid camera cursor".into());
    }
    let state = state.inner().clone();
    let expected = target.clone();
    let review_state = state.clone();
    let status = run_library_sync_blocking(move || {
        let _gate = lock_secure_credential_mutation()?;
        expected.check_under_gate(&review_state)
    })
    .await?;
    if status.mode == "CLIENT" {
        return run_library_sync_blocking(move || {
            let host = target.host_base_url.as_deref().ok_or("Missing Host")?;
            let input = library_sync_host_input(host, Some(&target.library_id));
            let (_, _, peer) = prepare_library_sync_host_write_for_generation(
                &state,
                &input,
                Some(target.target_generation),
            )?;
            let query = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("printer_id", &printer_id)
                .append_pair("library_id", &target.library_id)
                .extend_pairs(run_id.as_deref().map(|id| ("run_id", id)))
                .extend_pairs(
                    camera_cursor
                        .as_deref()
                        .map(|cursor| ("camera_cursor", cursor)),
                )
                .append_pair("kind", kind.name())
                .finish();
            let media: PrinterMedia = read_authenticated_host_json(
                &state,
                &format!("/api/v1/library/printer-media?{query}"),
                &peer,
                std::time::Duration::from_secs(30),
                Some(2 * 1024 * 1024 * 4 / 3 + 131072),
            )?;
            if !media.valid_video(kind, camera_cursor.as_deref()) {
                return Err("Invalid Host video".into());
            }
            if let Some(image) = &media.data_url {
                let encoded = image
                    .strip_prefix(&format!("data:{};base64,", kind.mime()))
                    .ok_or("Invalid Host image type")?;
                let bytes = STANDARD.decode(encoded).map_err(|_| "Invalid Host image")?;
                let valid = match kind {
                    MediaKind::Usage => false,
                    MediaKind::Plate | MediaKind::History => {
                        bytes.starts_with(b"\x89PNG\r\n\x1a\n")
                    }
                    MediaKind::Camera => {
                        bytes.starts_with(&[0xff, 0xd8]) && bytes.ends_with(&[0xff, 0xd9])
                    }
                };
                if bytes.len() > 2 * 1024 * 1024 || !valid || media.status != "ready" {
                    return Err("Invalid Host image".into());
                }
            }
            ensure_library_sync_target_current(&state, &peer)?;
            Ok(media)
        })
        .await;
    }
    // Keep the local printer read out of the desktop dispatcher's stack frame,
    // including when the paired client only forwards the request to its Host.
    use tauri::Manager;
    let local = (matches!(kind, MediaKind::History) && run_id.is_some()).then(|| LocalCapture {
        downloads: app.path().download_dir().ok(),
    });
    Box::pin(fetch_from(
        state.db_path,
        state.credentials,
        target.target_generation,
        MediaQuery {
            library_id: target.library_id,
            printer_id,
            kind,
            run_id,
            camera_cursor,
        },
        local,
    ))
    .await
}

#[cfg(test)]
#[path = "printer_media_tests.rs"]
mod tests;
