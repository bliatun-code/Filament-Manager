use crate::backend::database_catalog_swatch_fill::CatalogSwatchFill;
use crate::backend::database_catalog_swatch_review::EditedCatalogColorRef;
use crate::backend::filament_database::{PrinterRow, SpoolLoanRow};
use crate::backend::purchase_receipt_metadata::PurchaseReceiptMetadata;
use crate::backend::statistics::InventoryOverview;
use crate::optional_update::OptionalUpdate;
use crate::printer_settings_commands::BambuLiveIntegrationSettingsEntry;
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Default)]
pub(crate) struct PaginationQuery {
    pub(crate) limit: Option<i64>,
    pub(crate) offset: Option<i64>,
}

#[derive(Deserialize, Default)]
pub(crate) struct WishlistPageQuery {
    pub(crate) limit: Option<i64>,
    pub(crate) reviewed_item_id: Option<String>,
}

#[derive(Deserialize, Default)]
pub(crate) struct CatalogListQuery {
    pub(crate) limit: Option<i64>,
    pub(crate) search: Option<String>,
}

#[derive(Deserialize, Default)]
pub(crate) struct QrLookupQuery {
    pub(crate) qr_code: Option<String>,
}

#[derive(Deserialize, Default)]
pub(crate) struct LoanListQuery {
    pub(crate) limit: Option<i64>,
    pub(crate) include_returned: Option<bool>,
    pub(crate) direction: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct CompanionPrinterSettingsResponse {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) project_runs: Option<Vec<crate::backend::database_project_runs::ProjectRun>>,
    pub(crate) active_printer_id: Option<String>,
    pub(crate) printers: Vec<PrinterRow>,
    pub(crate) printer_models: Vec<String>,
    pub(crate) bambu_live_integrations: Vec<BambuLiveIntegrationSettingsEntry>,
}

#[derive(Deserialize, Default)]
pub(crate) struct FilamentConsumptionQuery {
    pub(crate) limit: Option<i64>,
    pub(crate) printer_id: Option<String>,
}

#[derive(Deserialize, Default)]
pub(crate) struct SpoolDetailQuery {
    pub(crate) history_limit: Option<i64>,
    pub(crate) usage_limit: Option<i64>,
}

#[derive(Deserialize)]
pub(crate) struct UpdateWeightRequest {
    pub(crate) grams: i64,
}

#[derive(Deserialize)]
pub(crate) struct UpdateSpoolTareWeightRequest {
    pub(crate) grams: i64,
}

#[derive(Deserialize)]
pub(crate) struct UpdateSpoolRfidTagRequest {
    pub(crate) rfid_tag: Option<String>,
    pub(crate) rfid_observed_at: Option<String>,
}

#[derive(Deserialize, Default)]
pub(crate) struct DeleteSpoolRequest {
    pub(crate) reason: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct UpdatePrinterSlotAssignmentRequest {
    pub(crate) spool_id: Option<String>,
    pub(crate) rfid_override_tray_uuid: Option<String>,
    pub(crate) rfid_override_color_hex: Option<String>,
    pub(crate) clear_live_cache_before_next_refresh: Option<bool>,
}

#[derive(Deserialize)]
pub(crate) struct PrinterSlotOperationRequest {
    #[serde(default)]
    pub(crate) expected_current_spool_id: OptionalUpdate<String>,
    #[serde(default)]
    pub(crate) target_spool_id: OptionalUpdate<String>,
    pub(crate) outgoing_measured_total_g: Option<i64>,
    pub(crate) incoming_measured_total_g: Option<i64>,
}

#[derive(Deserialize)]
pub(crate) struct RecordPrintUsageRequest {
    pub(crate) grams: i64,
    pub(crate) job_name: Option<String>,
    pub(crate) success: Option<bool>,
}

#[derive(Deserialize)]
pub(crate) struct AcceptBambuLiveWeightEstimateRequest {
    pub(crate) expected_weight_seen_at: String,
    pub(crate) expected_remaining_grams: i64,
    pub(crate) expected_current_grams: Option<i64>,
}

#[derive(Deserialize)]
pub(crate) struct CreateSpoolLoanRequest {
    pub(crate) borrower_name: String,
    pub(crate) counterparty_contact: Option<String>,
    pub(crate) grams_out: Option<i64>,
    pub(crate) note: Option<String>,
    pub(crate) expected_return_at: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct CreateOwnedSpoolRequest {
    pub(crate) master_id: Option<String>,
    pub(crate) material: Option<String>,
    pub(crate) filament_name: Option<String>,
    pub(crate) color_name: Option<String>,
    pub(crate) vendor: Option<String>,
    pub(crate) initial_weight_g: Option<i64>,
    pub(crate) qr_code: Option<String>,
    pub(crate) location: Option<String>,
    pub(crate) hex_color: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct CreateBorrowedInSpoolRequest {
    pub(crate) master_id: Option<String>,
    pub(crate) owner_name: String,
    pub(crate) owner_contact: Option<String>,
    pub(crate) ownership_note: Option<String>,
    pub(crate) material: Option<String>,
    pub(crate) filament_name: Option<String>,
    pub(crate) color_name: Option<String>,
    pub(crate) vendor: Option<String>,
    pub(crate) initial_weight_g: Option<i64>,
    pub(crate) qr_code: Option<String>,
    pub(crate) location: Option<String>,
    pub(crate) hex_color: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct CreateWishlistItemRequest {
    pub(crate) master_id: Option<String>,
    pub(crate) material: String,
    pub(crate) filament_name: String,
    pub(crate) color_name: String,
    pub(crate) vendor: Option<String>,
    pub(crate) quantity: Option<i64>,
    pub(crate) note: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct UpdateWishlistItemStatusRequest {
    pub(crate) status: String,
}

#[derive(Deserialize)]
pub(crate) struct ReceiveWishlistItemRequest {
    pub(crate) quantity: i64,
    #[serde(default)]
    pub(crate) home_location: Option<String>,
    #[serde(default)]
    pub(crate) purchase_metadata: Option<PurchaseReceiptMetadata>,
}

#[derive(Deserialize)]
pub(crate) struct ReceiveIdempotentWishlistItemRequest {
    pub(crate) request_id: Option<String>,
    #[serde(flatten)]
    pub(crate) receipt: ReceiveWishlistItemRequest,
}

#[derive(Deserialize)]
pub(crate) struct SetActivePrinterRequest {
    pub(crate) printer_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct SaveBambuLiveIntegrationRequest {}

#[derive(Deserialize)]
pub(crate) struct UpdateMasterCatalogEntryRequest {
    pub(crate) material: String,
    pub(crate) filament_name: String,
    pub(crate) color_name: String,
    pub(crate) hex_color: Option<String>,
    pub(crate) product_url: Option<String>,
    pub(crate) vendor: Option<String>,
    pub(crate) default_weight: Option<i64>,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct FillMissingCatalogSwatchesRequest {
    pub(crate) fills: Vec<CatalogSwatchFill>,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct ReleaseEditedCatalogColorsRequest {
    pub(crate) rows: Vec<EditedCatalogColorRef>,
}

#[derive(Deserialize)]
pub(crate) struct RefreshVendorCatalogRequest {
    pub(crate) vendor: String,
    pub(crate) material_types: Option<Vec<String>>,
}

#[derive(Deserialize)]
pub(crate) struct AuditVendorCatalogRequest {
    pub(crate) vendor: String,
}

#[derive(Deserialize)]
pub(crate) struct UpdateBorrowedInSpoolRequest {
    pub(crate) owner_name: String,
    pub(crate) owner_contact: Option<String>,
    pub(crate) ownership_note: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct UpdateSpoolOwnershipRequest {
    pub(crate) ownership_type: String,
    pub(crate) owner_name: Option<String>,
    pub(crate) owner_contact: Option<String>,
    pub(crate) ownership_note: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct UpdateSpoolDetailsRequest {
    /// Missing preserves the current QR code; null clears it and a string replaces it.
    #[serde(default)]
    pub(crate) qr_code: OptionalUpdate<String>,
    pub(crate) status: String,
    #[serde(default)]
    pub(crate) location: OptionalUpdate<String>,
    #[serde(default)]
    pub(crate) home_location: OptionalUpdate<String>,
    pub(crate) spool_tare_weight_g: Option<i64>,
    pub(crate) ownership: Option<UpdateSpoolOwnershipRequest>,
    #[serde(default)]
    pub(crate) purchase_metadata: Option<PurchaseReceiptMetadata>,
    /// Optional so older Companion clients keep their existing behavior while
    /// newer clients can explicitly protect an individual spool from price
    /// standard batches.
    #[serde(default)]
    pub(crate) purchase_price_batch_locked: Option<bool>,
}

#[derive(Deserialize)]
pub(crate) struct ReturnSpoolLoanRequest {
    pub(crate) returned_grams: i64,
    pub(crate) note: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct PairSessionRequest {
    pub(crate) pairing_token: String,
}

#[derive(Serialize)]
pub(crate) struct CompanionHealthResponse {
    pub(crate) ok: bool,
    pub(crate) app_version: &'static str,
    pub(crate) build_number: &'static str,
    pub(crate) build_kind: crate::desktop_build::BuildKind,
    pub(crate) api_version: &'static str,
    pub(crate) capabilities: &'static [&'static str],
    pub(crate) auth_mode: String,
    pub(crate) access_mode: &'static str,
    pub(crate) library_id: String,
    pub(crate) device_name: String,
    pub(crate) sync_mode: String,
}

pub(crate) const LOAN_METADATA_CAPABILITY: &str = "loan-contact-and-expected-return";
pub(crate) const INVENTORY_ROLL_STATUS_CAPABILITY: &str = "inventory-roll-status-v1";
pub(crate) const INVENTORY_MARK_EMPTY_CAPABILITY: &str = "inventory-mark-empty-v1";
pub(crate) const INVENTORY_BULK_MUTATION_CAPABILITY: &str = "inventory-bulk-mutations";
pub(crate) const INVENTORY_LOCATIONS_CAPABILITY: &str = "inventory-locations-v1";
pub(crate) const SPOOL_COMMON_DETAILS_V2_CAPABILITY: &str = "spool-common-details-v2";
pub(crate) const PURCHASE_RECEIPT_METADATA_CAPABILITY: &str = "purchase-receipt-metadata";
pub(crate) const WISHLIST_RECEIPT_LOCATION_CAPABILITY: &str = "wishlist-receipt-location-v1";
pub(crate) const WISHLIST_RECEIPT_IDEMPOTENCY_CAPABILITY: &str = "wishlist-receipt-idempotency-v1";
pub(crate) const EXISTING_SPOOL_RFID_CAPABILITY: &str = "existing-spool-ams-rfid-v1";
pub(crate) const AMS_REGISTRATION_CAPABILITY: &str = "catalog-ams-registration-v1";
pub(crate) const CATALOG_SPOOL_BATCH_CAPABILITY: &str = "catalog-spool-batch-v1";
pub(crate) const LOAN_HISTORY_CSV: &str = "loan-history-csv-v1";

#[derive(Deserialize)]
pub(crate) struct LoanExportQuery {
    pub(crate) library_id: String,
    pub(crate) direction: LoanExportDirection,
}

#[derive(Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub(crate) enum LoanExportDirection {
    All,
    Inbound,
    Outbound,
}

impl LoanExportDirection {
    pub(crate) fn as_str(&self) -> &'static str {
        match self {
            Self::All => "ALL",
            Self::Inbound => "INBOUND",
            Self::Outbound => "OUTBOUND",
        }
    }
}

pub(crate) const LOAN_WORKSPACE_COUNTS: &str = "loan-workspace-counts-v1";
pub(crate) const STOCK_PURCHASE_COUNT_CAPABILITY: &str = "stock-purchase-count-v1";
pub(crate) const PURCHASE_QUEUE_CAPABILITY: &str = "purchase-queue-page-v1";
pub(crate) const STOCK_SORT_CAPABILITY: &str = "stock-sort-v1";
pub(crate) const STOCK_LIST_CAPABILITY: &str = "stock-list-rows-v1";
pub(crate) const STOCK_CARD_FILTER_CAPABILITY: &str = "stock-card-filters-v1";
pub(crate) const STOCK_CARD_SEARCH_CAPABILITY: &str = "stock-card-search-v1";
pub(crate) const STOCK_CARDS_CAPABILITY: &str = "stock-cards-v1";
pub(crate) const DASHBOARD_PURCHASE_CAPABILITY: &str = "dashboard-purchase-v1";
pub(crate) const LOCATION_SPOOLS_CAPABILITY: &str = "location-spools-v1";
pub(crate) const LOAN_PICKER_CAPABILITY: &str = "loan-spool-picker-v1";
pub(crate) const PRINTER_PICKER_CAPABILITY: &str = "printer-spool-picker-v1";
pub(crate) const PRINTER_SLOT_OPERATIONS_CAPABILITY: &str = "printer-slot-operations-v1";
pub(crate) const PRINTER_SLOT_WEIGHT_CORRECTION_CAPABILITY: &str =
    "printer-slot-weight-correction-v1";
pub(crate) const STATISTICS_VALUE_COST_REPORT_CAPABILITY: &str = "statistics-value-cost-report";
pub(crate) const DEFAULT_PURCHASE_CURRENCY_CAPABILITY: &str = "default-purchase-currency-v1";
pub(crate) const FILAMENT_PRICE_STANDARDS_CAPABILITY: &str = "filament-price-standards-v1";
pub(crate) const VENDOR_CATALOG_DISCOVERY_CAPABILITY: &str = "vendor-catalog-discovery-v1";
pub(crate) const CATALOG_BRANDS_CAPABILITY: &str = "catalog-brands-v1";
pub(crate) const CATALOG_REFRESH_JOBS_CAPABILITY: &str = "catalog-refresh-jobs-v1";
pub(crate) const CATALOG_SWATCH_FILL_CAPABILITY: &str = "catalog-swatch-fill-v1";
pub(crate) const CATALOG_COLOR_REVIEW_CAPABILITY: &str = "catalog-color-review-v1";

#[derive(Serialize)]
pub(crate) struct CompanionLibrarySnapshotResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) dashboard_stock: Option<crate::backend::dashboard_stock::DashboardStock>,
    pub(crate) ok: bool,
    pub(crate) app_version: &'static str,
    pub(crate) build_number: &'static str,
    pub(crate) captured_at: String,
    pub(crate) library_id: String,
    pub(crate) device_name: String,
    pub(crate) sync_mode: String,
    pub(crate) inventory: InventoryOverview,
    pub(crate) active_loans: i64,
    pub(crate) printers: i64,
}

#[derive(Deserialize)]
pub(crate) struct SavePrinterRequest {
    #[serde(flatten)]
    pub(crate) printer: crate::backend::inventory_engine::CreatePrinterInput,
    #[serde(default)]
    pub(crate) require_existing: bool,
}

#[derive(serde::Deserialize, Serialize)]
pub(crate) struct SavePrinterResponse {
    pub(crate) ok: bool,
    #[serde(default)]
    pub(crate) message: String,
    // Older Hosts do not report the effects of resizing an AMS.
    pub(crate) placements_changed: Option<bool>,
}

#[derive(Serialize)]
pub(crate) struct WriteResponse {
    pub(crate) ok: bool,
    pub(crate) message: String,
}

#[derive(Serialize)]
pub(crate) struct SessionStatusResponse {
    pub(crate) ok: bool,
    pub(crate) auth_mode: String,
    pub(crate) access_mode: String,
    pub(crate) authenticated: bool,
    pub(crate) csrf_token: Option<String>,
    pub(crate) can_renew: bool,
}

#[derive(Serialize)]
pub(crate) struct LoanWriteResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) counts: Option<crate::backend::database_loan_workspace::LoanWorkspaceCounts>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) spool: Option<crate::backend::filament_database::SpoolWithMasterRow>,
    pub(crate) ok: bool,
    pub(crate) message: String,
    pub(crate) loan: SpoolLoanRow,
}

#[derive(Serialize)]
pub(crate) struct CreateSpoolResponse {
    pub(crate) ok: bool,
    pub(crate) message: String,
    pub(crate) spool_id: String,
}

pub(crate) const INVENTORY_ROLL_WEIGHT_CAPABILITY: &str = "inventory-roll-weight-v1";
