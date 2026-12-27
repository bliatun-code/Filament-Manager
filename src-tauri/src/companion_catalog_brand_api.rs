use crate::backend::database_catalog_brands::{CatalogBrandAddResult, CatalogBrandPreview};
use crate::backend::open_filament_database::CatalogBrandSummary;
use crate::companion_error::CompanionApiError;
use crate::companion_state::CompanionApiState;
use axum::extract::{Path, State};
use axum::Json;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub(crate) struct AddCatalogBrandRequest {
    /// The dataset version the user was shown.
    pub(crate) version: String,
}

pub(super) async fn handle_list_catalog_brands(
    State(state): State<CompanionApiState>,
) -> Result<Json<Vec<CatalogBrandSummary>>, CompanionApiError> {
    state
        .run_blocking("catalog brand list", |state| {
            Ok(Json(state.service.list_catalog_brands()?))
        })
        .await
}

pub(super) async fn handle_preview_catalog_brand(
    State(state): State<CompanionApiState>,
    Path(slug): Path<String>,
) -> Result<Json<CatalogBrandPreview>, CompanionApiError> {
    state
        .run_blocking("catalog brand preview", move |state| {
            Ok(Json(state.service.preview_catalog_brand(&slug)?))
        })
        .await
}

pub(super) async fn handle_add_catalog_brand(
    State(state): State<CompanionApiState>,
    Path(slug): Path<String>,
    Json(request): Json<AddCatalogBrandRequest>,
) -> Result<Json<CatalogBrandAddResult>, CompanionApiError> {
    state
        .run_blocking("catalog brand add", move |state| {
            Ok(Json(
                state.service.add_catalog_brand(&slug, &request.version)?,
            ))
        })
        .await
}
