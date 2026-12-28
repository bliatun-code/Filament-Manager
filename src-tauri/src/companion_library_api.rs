use crate::backend::database_catalog_queries::CATALOG_LIST_MAX_ROWS;
use crate::backend::database_loan_picker::{LoanPickerPage, LoanPickerQuery};
use crate::backend::database_location_spools::{LocationSpoolPage, LocationSpoolQuery};
use crate::backend::database_printer_picker::{PrinterPickerPage, PrinterPickerQuery};
use crate::backend::database_stock_cards::StockCardQuery;
use crate::backend::filament_database::{
    FilamentDatabase, FilamentMasterCatalogRow, FilamentStandardsSnapshot, PrinterOverviewRow,
    SpoolLoanDetailsRow, SpoolLoanRow, SpoolWithMasterRow, WishlistItemRow,
};
use crate::backend::statistics::{
    FilamentConsumptionRow, StatisticsEngine, StatisticsPeriod, StatisticsTrace,
};
use crate::companion_error::CompanionApiError;
use crate::companion_http::require_allowed_host;
use crate::companion_models::{
    CatalogListQuery, CompanionHealthResponse, CompanionLibrarySnapshotResponse,
    CompanionPrinterSettingsResponse, FilamentConsumptionQuery, LoanListQuery, PaginationQuery,
    CATALOG_BRANDS_CAPABILITY, CATALOG_REFRESH_JOBS_CAPABILITY, CATALOG_SPOOL_BATCH_CAPABILITY,
    FILAMENT_PRICE_STANDARDS_CAPABILITY, INVENTORY_BULK_MUTATION_CAPABILITY,
    INVENTORY_LOCATIONS_CAPABILITY, INVENTORY_MARK_EMPTY_CAPABILITY,
    INVENTORY_ROLL_STATUS_CAPABILITY, INVENTORY_ROLL_WEIGHT_CAPABILITY, LOAN_METADATA_CAPABILITY,
    PRINTER_SLOT_OPERATIONS_CAPABILITY, PURCHASE_RECEIPT_METADATA_CAPABILITY,
    SPOOL_COMMON_DETAILS_V2_CAPABILITY, STATISTICS_VALUE_COST_REPORT_CAPABILITY,
    VENDOR_CATALOG_DISCOVERY_CAPABILITY, WISHLIST_RECEIPT_IDEMPOTENCY_CAPABILITY,
    WISHLIST_RECEIPT_LOCATION_CAPABILITY,
};
use crate::companion_models::{
    LOAN_PICKER_CAPABILITY, LOCATION_SPOOLS_CAPABILITY, PRINTER_PICKER_CAPABILITY,
};
use crate::companion_state::CompanionApiState;
use crate::library_sync_models::{
    LibrarySyncDomainRevisionsResponse, LibrarySyncFullBackupResponse,
};
use crate::printer_settings_commands::sanitized_bambu_live_integrations;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::Json;

pub(super) async fn handle_health(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
) -> Result<Json<CompanionHealthResponse>, CompanionApiError> {
    state
        .run_blocking("health check", move |state| {
            require_allowed_host(&headers, &state.runtime)?;
            let identity = FilamentDatabase::open(&state.db_path)?.library_sync_identity()?;
            Ok(Json(CompanionHealthResponse {
                ok: true,
                app_version: env!("CARGO_PKG_VERSION"),
                build_number: env!("FILAMENT_MANAGER_BUILD_NUMBER"),
                build_kind: crate::desktop_build::BuildKind::current(),
                api_version: "v1",
                capabilities: &[
                    "library-overview-v1",
                    crate::automatic_backup::transport::CAPABILITY,
                    crate::studio_profile_sharing::CAPABILITY,
                    "project-library-v1",
                    "project-trash-v1",
                    "project-backup-v2",
                    LOAN_METADATA_CAPABILITY,
                    INVENTORY_BULK_MUTATION_CAPABILITY,
                    INVENTORY_MARK_EMPTY_CAPABILITY,
                    INVENTORY_ROLL_STATUS_CAPABILITY,
                    INVENTORY_ROLL_WEIGHT_CAPABILITY,
                    INVENTORY_LOCATIONS_CAPABILITY,
                    SPOOL_COMMON_DETAILS_V2_CAPABILITY,
                    PURCHASE_RECEIPT_METADATA_CAPABILITY,
                    WISHLIST_RECEIPT_LOCATION_CAPABILITY,
                    WISHLIST_RECEIPT_IDEMPOTENCY_CAPABILITY,
                    STATISTICS_VALUE_COST_REPORT_CAPABILITY,
                    FILAMENT_PRICE_STANDARDS_CAPABILITY,
                    crate::companion_models::DEFAULT_PURCHASE_CURRENCY_CAPABILITY,
                    VENDOR_CATALOG_DISCOVERY_CAPABILITY,
                    CATALOG_REFRESH_JOBS_CAPABILITY,
                    CATALOG_BRANDS_CAPABILITY,
                    crate::companion_models::CATALOG_SWATCH_FILL_CAPABILITY,
                    crate::companion_models::CATALOG_COLOR_REVIEW_CAPABILITY,
                    CATALOG_SPOOL_BATCH_CAPABILITY,
                    crate::companion_models::AMS_REGISTRATION_CAPABILITY,
                    crate::companion_models::EXISTING_SPOOL_RFID_CAPABILITY,
                    PRINTER_PICKER_CAPABILITY,
                    LOAN_PICKER_CAPABILITY,
                    crate::companion_models::STOCK_CARDS_CAPABILITY,
                    crate::companion_models::STOCK_CARD_SEARCH_CAPABILITY,
                    crate::companion_models::STOCK_CARD_FILTER_CAPABILITY,
                    crate::companion_models::STOCK_LIST_CAPABILITY,
                    crate::companion_models::STOCK_SORT_CAPABILITY,
                    crate::companion_models::STOCK_PURCHASE_COUNT_CAPABILITY,
                    crate::companion_models::PURCHASE_QUEUE_CAPABILITY,
                    crate::companion_models::DASHBOARD_PURCHASE_CAPABILITY,
                    LOCATION_SPOOLS_CAPABILITY,
                    crate::companion_models::LOAN_WORKSPACE_COUNTS,
                    crate::companion_models::LOAN_HISTORY_CSV,
                    PRINTER_SLOT_OPERATIONS_CAPABILITY,
                    crate::companion_models::PRINTER_SLOT_WEIGHT_CORRECTION_CAPABILITY,
                ],
                auth_mode: state.runtime.auth_mode().to_string(),
                access_mode: "trusted-lan",
                library_id: identity.library_id,
                device_name: identity.device_name,
                sync_mode: identity.mode,
            }))
        })
        .await
}

pub(super) async fn handle_default_purchase_currency(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
) -> Result<Json<Option<String>>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    state
        .run_blocking("default purchase currency", move |state| {
            Ok(Json(
                FilamentDatabase::open(&state.db_path)?.default_purchase_currency()?,
            ))
        })
        .await
}

pub(super) async fn handle_library_filament_standards(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
) -> Result<Json<FilamentStandardsSnapshot>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    let snapshot = state
        .run_blocking("library filament standards", move |state| {
            state
                .service
                .get_filament_standards()
                .map_err(CompanionApiError::from)
        })
        .await?;
    Ok(Json(snapshot))
}

#[derive(serde::Deserialize)]
pub(super) struct SnapshotQuery {
    #[serde(default)]
    dashboard: bool,
}

pub(super) async fn handle_library_snapshot(
    Query(query): Query<SnapshotQuery>,
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
) -> Result<Json<CompanionLibrarySnapshotResponse>, CompanionApiError> {
    state
        .run_blocking("library snapshot", move |state| {
            require_allowed_host(&headers, &state.runtime)?;
            let snapshot = state
                .service
                .library_snapshot(query.dashboard)
                .map_err(CompanionApiError::from)?;

            Ok(Json(CompanionLibrarySnapshotResponse {
                dashboard_stock: snapshot.dashboard_stock,
                ok: true,
                app_version: env!("CARGO_PKG_VERSION"),
                build_number: env!("FILAMENT_MANAGER_BUILD_NUMBER"),
                captured_at: snapshot.captured_at,
                library_id: snapshot.identity.library_id,
                device_name: snapshot.identity.device_name,
                sync_mode: snapshot.identity.mode,
                inventory: snapshot.inventory,
                active_loans: snapshot.active_loans,
                printers: snapshot.printers,
            }))
        })
        .await
}

pub(super) async fn handle_library_domain_revisions(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
) -> Result<Json<LibrarySyncDomainRevisionsResponse>, CompanionApiError> {
    state
        .run_blocking("library domain revisions", move |state| {
            require_allowed_host(&headers, &state.runtime)?;
            let db = FilamentDatabase::open(&state.db_path).map_err(CompanionApiError::from)?;
            // Initialize the stable library ID before entering the read-only
            // snapshot; the getter may persist it on a brand-new database.
            db.get_library_sync_library_id()
                .map_err(CompanionApiError::from)?;
            let (library_id, revisions) = db
                .with_read_transaction(|snapshot| {
                    Ok((
                        snapshot.get_library_sync_library_id()?,
                        snapshot.library_domain_revisions()?,
                    ))
                })
                .map_err(CompanionApiError::from)?;
            Ok(Json(LibrarySyncDomainRevisionsResponse {
                library_id,
                revisions,
            }))
        })
        .await
}

pub(super) async fn handle_printer_picker_page(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Json(query): Json<PrinterPickerQuery>,
) -> Result<Json<PrinterPickerPage>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    state
        .run_blocking("printer spool picker", move |state| {
            let db = FilamentDatabase::open(&state.db_path)?;
            db.printer_picker_page(&query)
                .map(Json)
                .map_err(CompanionApiError::from)
        })
        .await
}

pub(super) fn loan_write_receipt(
    state: &CompanionApiState,
    loan: SpoolLoanRow,
    message: &str,
) -> crate::companion_models::LoanWriteResponse {
    // The loan has committed. A failure reading the optional cache data must
    // still deliver its acknowledgement, so a Client never replays the write.
    let snapshot = FilamentDatabase::open(&state.db_path)
        .and_then(|db| {
            db.with_read_transaction(|db| {
                Ok((
                    db.get_spool_with_master_by_id(&loan.spool_id)?,
                    Some(db.loan_workspace_counts()?),
                ))
            })
        })
        .unwrap_or_default();
    crate::companion_models::LoanWriteResponse {
        ok: true,
        message: message.into(),
        loan,
        spool: snapshot.0,
        counts: snapshot.1,
    }
}

pub(super) async fn handle_loan_workspace_counts(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
) -> Result<Json<crate::backend::database_loan_workspace::LoanWorkspaceCounts>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    state
        .run_blocking("loan workspace counts", move |state| {
            Ok(Json(
                FilamentDatabase::open(&state.db_path)?.loan_workspace_counts()?,
            ))
        })
        .await
}

pub(super) async fn handle_loan_picker_page(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Json(query): Json<LoanPickerQuery>,
) -> Result<Json<LoanPickerPage>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    state
        .run_blocking("loan spool picker", move |state| {
            let db = FilamentDatabase::open(&state.db_path)?;
            db.loan_picker_page(&query)
                .map(Json)
                .map_err(CompanionApiError::from)
        })
        .await
}

pub(super) async fn handle_stock_purchase_count(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Json(query): Json<crate::backend::database_wishlist_queue::StockPurchaseQuery>,
) -> Result<Json<crate::backend::database_wishlist_queue::StockPurchaseSnapshot>, CompanionApiError>
{
    require_allowed_host(&headers, &state.runtime)?;
    state
        .run_blocking("stock purchase count", move |state| {
            Ok(Json(
                FilamentDatabase::open(&state.db_path)?.stock_purchase_snapshot(&query)?,
            ))
        })
        .await
}

pub(super) async fn handle_purchase_queue_page(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Json(query): Json<crate::backend::database_wishlist_queue::PurchaseQueueQuery>,
) -> Result<Json<crate::backend::database_wishlist_queue::PurchaseQueuePage>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    state
        .run_blocking("purchase queue", move |state| {
            Ok(Json(
                FilamentDatabase::open(&state.db_path)?.purchase_queue_page(&query)?,
            ))
        })
        .await
}

pub(super) async fn handle_stock_cards(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Json(query): Json<StockCardQuery>,
) -> Result<axum::response::Response, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    state
        .run_blocking("stock cards", move |state| {
            let page = FilamentDatabase::open(&state.db_path)?.stock_card_page(&query)?;
            crate::companion_payload::stock_page::stock_page_response(&headers, &page)
        })
        .await
}

pub(super) async fn handle_location_spools(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Json(query): Json<LocationSpoolQuery>,
) -> Result<Json<LocationSpoolPage>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    state
        .run_blocking("location spools", move |state| {
            Ok(Json(
                FilamentDatabase::open(&state.db_path)?.location_spool_page(&query)?,
            ))
        })
        .await
}

pub(super) async fn handle_library_spools(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Query(query): Query<PaginationQuery>,
) -> Result<Json<Vec<SpoolWithMasterRow>>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    let limit = query.limit.unwrap_or(250).clamp(1, 2_500);
    let offset = query.offset.unwrap_or(0).max(0);
    let rows = state
        .run_blocking("library spool list", move |state| {
            state
                .service
                .list_spools(limit, offset)
                .map_err(CompanionApiError::from)
        })
        .await?;
    Ok(Json(rows))
}

pub(super) async fn handle_export_full_backup(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
) -> Result<Json<LibrarySyncFullBackupResponse>, CompanionApiError> {
    state
        .run_blocking("full backup export", move |state| {
            require_allowed_host(&headers, &state.runtime)?;
            state.with_authoritative_db(|db| {
                crate::companion_session::require_paired_desktop(
                    &state.sessions,
                    &state.db_path,
                    &headers,
                )?;
                let content = db
                    .export_full_backup_json()
                    .map_err(CompanionApiError::from)?;
                Ok(Json(LibrarySyncFullBackupResponse { content }))
            })
        })
        .await
}

pub(super) async fn handle_library_printers(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
) -> Result<Json<Vec<PrinterOverviewRow>>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    let rows = state
        .run_blocking("library printer list", move |state| {
            state
                .service
                .list_printer_overview()
                .map_err(CompanionApiError::from)
        })
        .await?;
    Ok(Json(rows))
}

#[derive(serde::Deserialize)]
pub(super) struct PrinterHistoryQuery {
    history_printer: Option<String>,
}

pub(super) async fn handle_library_printer_settings(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Query(query): Query<PrinterHistoryQuery>,
) -> Result<Json<CompanionPrinterSettingsResponse>, CompanionApiError> {
    state
        .run_blocking("library printer settings", move |state| {
            require_allowed_host(&headers, &state.runtime)?;
            let db = FilamentDatabase::open(&state.db_path).map_err(CompanionApiError::from)?;
            let (bambu_live_integrations, printers, project_runs) = db
                .with_read_transaction(|snapshot| {
                    let integrations =
                        crate::bambu_live_sync::printer_display_integrations(snapshot)?;
                    let runs = query
                        .history_printer
                        .as_deref()
                        .map(|id| snapshot.recent_project_runs(id))
                        .transpose()?;
                    Ok((integrations, snapshot.list_printers()?, runs))
                })
                .map_err(CompanionApiError::from)?;
            let bambu_live_integrations = sanitized_bambu_live_integrations(
                bambu_live_integrations,
                &state.credentials,
                true,
            )
            .map_err(CompanionApiError::Internal)?;

            Ok(Json(CompanionPrinterSettingsResponse {
                project_runs,
                active_printer_id: None,
                printers,
                printer_models: Vec::new(),
                bambu_live_integrations,
            }))
        })
        .await
}

pub(super) async fn handle_library_loan_export(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Query(query): Query<crate::companion_models::LoanExportQuery>,
) -> Result<Json<crate::inventory_command_support::ExportPayload>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    state
        .run_blocking("library loan CSV", move |state| {
            let db = FilamentDatabase::open(&state.db_path)?;
            let content = db.with_read_transaction(|snapshot| {
                let status = snapshot.get_library_sync_page_status()?;
                if status.mode == "CLIENT" || status.library_id != query.library_id {
                    return Err(
                        crate::backend::database_result::InventoryError::InvalidOperation {
                            code: "common.invalid_request",
                            message: "The selected library changed.".into(),
                        },
                    );
                }
                snapshot.export_loans_csv_for_direction(true, Some(query.direction.as_str()))
            })?;
            Ok(Json(crate::inventory_command_support::ExportPayload {
                content,
            }))
        })
        .await
}

pub(super) async fn handle_library_loans(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Query(query): Query<LoanListQuery>,
) -> Result<Json<Vec<SpoolLoanDetailsRow>>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    let limit = query.limit.unwrap_or(250).clamp(1, 2_500);
    let include_returned = query.include_returned.unwrap_or(true);
    let direction = query
        .direction
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("ALL");
    let direction = direction.to_string();
    let rows = state
        .run_blocking("library loan list", move |state| {
            state
                .service
                .list_spool_loans(limit, include_returned, Some(&direction))
                .map_err(CompanionApiError::from)
        })
        .await?;
    Ok(Json(rows))
}

pub(super) async fn handle_library_filament_consumption(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Query(query): Query<FilamentConsumptionQuery>,
) -> Result<Json<Vec<FilamentConsumptionRow>>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    let limit = query.limit.unwrap_or(500).clamp(1, 2_000);
    let printer_id = query
        .printer_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let rows = state
        .run_blocking("library filament consumption", move |state| {
            let stats = StatisticsEngine::open(&state.db_path)
                .map_err(|error| CompanionApiError::Internal(error.to_string()))?;
            stats
                .filament_consumption(limit, printer_id.as_deref())
                .map_err(|error| CompanionApiError::Internal(error.to_string()))
        })
        .await?;
    Ok(Json(rows))
}

#[derive(serde::Deserialize)]
pub(super) struct PeriodReportQuery {
    #[serde(flatten)]
    period: StatisticsPeriod,
    trace: Option<StatisticsTrace>,
}

pub(super) async fn handle_library_statistics_period_report(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Query(query): Query<PeriodReportQuery>,
) -> Result<Json<crate::backend::statistics::StatisticsPeriodReport>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    let report = state
        .run_blocking("library statistics period report", move |state| {
            let stats = StatisticsEngine::open(&state.db_path)
                .map_err(|error| CompanionApiError::Internal(error.to_string()))?;
            stats
                .period_report_with_trace(&query.period, query.trace)
                .map_err(|error| match error {
                    crate::backend::statistics::StatisticsPeriodError::InvalidPeriod(message) => {
                        CompanionApiError::BadRequest(message)
                    }
                    crate::backend::statistics::StatisticsPeriodError::Database(error) => {
                        CompanionApiError::Internal(error.to_string())
                    }
                })
        })
        .await?;
    Ok(Json(report))
}

pub(super) async fn handle_library_catalog_masters(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Query(query): Query<CatalogListQuery>,
) -> Result<Json<Vec<FilamentMasterCatalogRow>>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    let limit = query.limit.unwrap_or(1_000).clamp(1, CATALOG_LIST_MAX_ROWS);
    let search = query.search;
    let rows = state
        .run_blocking("library catalog list", move |state| {
            state
                .service
                .list_master_catalog(limit, search.as_deref())
                .map_err(CompanionApiError::from)
        })
        .await?;
    Ok(Json(rows))
}

pub(super) async fn handle_library_wishlist_items(
    State(state): State<CompanionApiState>,
    headers: HeaderMap,
    Query(query): Query<crate::companion_models::WishlistPageQuery>,
) -> Result<Json<Vec<WishlistItemRow>>, CompanionApiError> {
    require_allowed_host(&headers, &state.runtime)?;
    let limit = query.limit.unwrap_or(500).clamp(1, 2_000);
    let rows = state
        .run_blocking("library wishlist list", move |state| {
            state
                .service
                .list_wishlist_items(limit, query.reviewed_item_id.as_deref())
                .map_err(CompanionApiError::from)
        })
        .await?;
    Ok(Json(rows))
}
