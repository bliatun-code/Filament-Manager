//! Use the same gate and local policy for scheduled work, native setting
//! changes and actions from a paired desktop. Never accept a caller ID over HTTP.
use super::{parse_schedule, Schedule, KEY};
use crate::{
    active_library_gateway::{require_reviewed_local_library_under_gate, LocalLibraryReview},
    backend::filament_database::{FilamentDatabase, LibrarySyncPageStatusRow},
    companion_error::CompanionApiError as Error,
    companion_session::paired_desktop_id,
    companion_state::CompanionApiState,
    secure_credential_mutation::lock_secure_credential_mutation,
    state::AppState,
};
use axum::http::HeaderMap;

pub(super) enum Access<'a> {
    Local(&'a AppState, &'a LocalLibraryReview),
    Paired(&'a CompanionApiState, &'a HeaderMap),
}

pub(super) struct Identity {
    pub(super) target: LibrarySyncPageStatusRow,
    pub(super) device: Option<String>,
}

impl Identity {
    pub(super) fn manager_key(&self, device: &str) -> String {
        format!("{}:{device}", self.target.library_id)
    }

    pub(super) fn allowed(&self, schedule: &Schedule) -> bool {
        self.device
            .as_ref()
            .is_none_or(|id| schedule.managers.contains(&self.manager_key(id)))
    }
}

pub(super) fn conflict() -> Error {
    Error::CodedConflict("common.invalid_request")
}

pub(super) fn denied() -> Error {
    Error::Forbidden("Backup administration requires host approval".into())
}

pub(super) fn message(error: Error) -> String {
    match error {
        Error::Forbidden(_) => "BACKUP_ACCESS",
        Error::CodedConflict(_) | Error::Conflict => "BACKUP_CHANGED",
        Error::BadRequest(_) | Error::NotFound(_) | Error::CodedBadRequest(_) => "BACKUP_INVALID",
        _ => "BACKUP_FAILED",
    }
    .into()
}

impl Access<'_> {
    pub(super) fn path(&self) -> &str {
        match self {
            Self::Local(app, _) => &app.db_path,
            Self::Paired(state, _) => &state.db_path,
        }
    }

    pub(super) fn checked<T>(
        &self,
        action: impl FnOnce(&FilamentDatabase, Identity, Schedule) -> Result<T, Error>,
    ) -> Result<T, Error> {
        let dispatch = |db: &FilamentDatabase, device: Option<String>| {
            let target = db.get_library_sync_page_status()?;
            if device.is_some() && target.mode != "HOST" {
                return Err(conflict());
            }
            let policy = parse_schedule(db.get_setting(KEY)?, &target.library_id)
                .map_err(Error::Internal)?;
            action(db, Identity { target, device }, policy)
        };
        match self {
            Self::Local(app, review) => {
                let _gate = lock_secure_credential_mutation().map_err(Error::Internal)?;
                require_reviewed_local_library_under_gate(
                    app,
                    &review.library_id,
                    review.target_generation,
                )
                .map_err(|_| conflict())?;
                dispatch(&FilamentDatabase::open(&app.db_path)?, None)
            }
            Self::Paired(state, headers) => state.with_authoritative_db(|db| {
                let id = paired_desktop_id(&state.sessions, &state.db_path, headers)?;
                dispatch(db, Some(id))
            }),
        }
    }
}
