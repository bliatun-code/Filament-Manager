use crate::{
    companion_error::CompanionApiError as Error,
    companion_state::CompanionApiState,
    library_sync_command_support::{
        library_sync_host_input, prepare_library_sync_host_write_for_generation,
    },
    library_sync_host_client::{
        perform_library_sync_host_write_and_parse_for_target, LIBRARY_SYNC_REQUEST_TIMEOUT,
    },
    library_sync_target_guard::{ensure_library_sync_target_current, LibraryReadTarget},
    state::AppState,
};
use axum::{
    body::{to_bytes, Body},
    extract::State,
    Json,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const TTL: Duration = Duration::from_secs(600);
struct Photo {
    library: String,
    generation: u64,
    created: Instant,
    image: String,
}
#[derive(Clone, Default)]
pub(crate) struct PhotoStore(Arc<Mutex<HashMap<String, Photo>>>);

impl PhotoStore {
    pub(crate) fn clear(&self) {
        if let Ok(mut items) = self.0.lock() {
            items.clear();
        }
    }
    fn put(&self, photo: Photo) -> Result<String, Error> {
        let mut items = self
            .0
            .lock()
            .map_err(|_| Error::Internal("Photo store unavailable".into()))?;
        items.retain(|_, p| p.created.elapsed() < TTL);
        if items.len() >= 8 {
            return Err(Error::RateLimited(60));
        }
        let code = crate::companion_session::random_hex_token(5).to_ascii_uppercase();
        if items.contains_key(&code) {
            return Err(Error::Conflict);
        }
        items.insert(code.clone(), photo);
        Ok(code)
    }
    fn take(&self, code: &str, library: &str, generation: u64) -> Option<String> {
        let mut items = self.0.lock().ok()?;
        items.retain(|_, p| p.created.elapsed() < TTL);
        let p = items.get(code)?;
        if p.library != library || p.generation != generation {
            return None;
        }
        items.remove(code).map(|p| p.image)
    }
}

fn valid(image: &str) -> bool {
    image.len() <= 950_000
        && STANDARD
            .decode(image)
            .is_ok_and(|bytes| crate::bambu_live::plate_archive::valid_preview(&bytes))
}

pub(crate) async fn upload(
    State(state): State<CompanionApiState>,
    body: Body,
) -> Result<Json<String>, Error> {
    let bytes = tokio::time::timeout(Duration::from_secs(20), to_bytes(body, 1024 * 1024))
        .await
        .map_err(|_| Error::RequestTimeout)?
        .map_err(|_| Error::PayloadTooLarge)?;
    let photos = state.runtime.photos.clone();
    let code = state
        .run_blocking("upload project photo", move |state| {
            let image: String = serde_json::from_slice(&bytes)
                .map_err(|_| Error::BadRequest("Invalid image".into()))?;
            if !valid(&image) {
                return Err(Error::BadRequest("Invalid image".into()));
            }
            state.with_authoritative_db(|db| {
                let target = db.get_library_sync_page_status()?;
                state.runtime.photos.put(Photo {
                    library: target.library_id,
                    generation: target.target_generation,
                    created: Instant::now(),
                    image,
                })
            })
        })
        .await?;
    tokio::spawn(async move {
        tokio::time::sleep(TTL).await;
        if let Ok(mut items) = photos.0.lock() {
            items.retain(|_, p| p.created.elapsed() < TTL);
        }
    });
    Ok(Json(code))
}

pub(crate) async fn take(
    State(state): State<CompanionApiState>,
    Json(code): Json<String>,
) -> Result<Json<String>, Error> {
    state
        .run_blocking("take project photo", move |state| {
            state.with_authoritative_db(|db| {
                let target = db.get_library_sync_page_status()?;
                state
                    .runtime
                    .photos
                    .take(&code, &target.library_id, target.target_generation)
                    .map(Json)
                    .ok_or_else(|| Error::NotFound("Photo unavailable".into()))
            })
        })
        .await
}

#[tauri::command]
pub(crate) async fn take_project_photo(
    state: tauri::State<'_, AppState>,
    target: LibraryReadTarget,
    code: String,
) -> Result<String, String> {
    let state = state.inner().clone();
    crate::library_sync_blocking_executor::run_library_sync_blocking(move || {
        if code.len() != 10
            || !code.bytes().all(|b| b.is_ascii_hexdigit())
            || target.expected_library_id.trim().is_empty()
        {
            return Err("Invalid request".into());
        }
        let Some(base_url) = &target.base_url else {
            let _gate = crate::secure_credential_mutation::lock_secure_credential_mutation()?;
            crate::active_library_gateway::require_reviewed_local_library_under_gate(
                &state,
                &target.expected_library_id,
                target.target_generation,
            )?;
            return state
                .companion
                .trusted_lan
                .photos
                .take(&code, &target.expected_library_id, target.target_generation)
                .ok_or_else(|| "Photo unavailable".into());
        };
        let host = library_sync_host_input(base_url, Some(&target.expected_library_id));
        let (_, _, guard) = prepare_library_sync_host_write_for_generation(
            &state,
            &host,
            Some(target.target_generation),
        )?;
        let image: String = perform_library_sync_host_write_and_parse_for_target(
            &state,
            "/api/v1/library/project-photo",
            &code,
            &guard,
            Some(LIBRARY_SYNC_REQUEST_TIMEOUT),
        )?;
        ensure_library_sync_target_current(&state, &guard)?;
        if !valid(&image) {
            return Err("Invalid image".into());
        }
        Ok(image)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn project_photo_is_single_use_scoped_bounded_and_expires() {
        let store = PhotoStore::default();
        let photo = || Photo {
            library: "a".into(),
            generation: 3,
            created: Instant::now(),
            image: "test".into(),
        };
        let code = store.put(photo()).unwrap();
        assert!(store.take(&code, "b", 3).is_none());
        assert!(store.take(&code, "a", 4).is_none());
        assert_eq!(store.take(&code, "a", 3).as_deref(), Some("test"));
        assert!(store.take(&code, "a", 3).is_none());
        let code = store
            .put(Photo {
                created: Instant::now() - TTL,
                ..photo()
            })
            .unwrap();
        assert!(store.take(&code, "a", 3).is_none());
        for _ in 0..8 {
            store.put(photo()).unwrap();
        }
        assert!(store.put(photo()).is_err());
        store.clear();
        assert!(store.put(photo()).is_ok());
        assert!(!valid("YWJj"));
    }
}
