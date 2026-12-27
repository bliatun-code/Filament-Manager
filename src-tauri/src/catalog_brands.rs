use crate::app_error::inventory_error_to_command_string;
use crate::app_services::CompanionService;
use crate::backend::database_catalog_brands::{CatalogBrandAddResult, CatalogBrandPreview};
use crate::backend::database_result::InventoryResult;
use crate::backend::filament_database::FilamentDatabase;
use crate::backend::open_filament_database::{
    self, load_catalog_brand, BrandCatalog, CatalogBrandSummary,
};
use crate::state::AppState;

// Each call checks the authority before the network request, so a Client never
// fetches brands for its own shadow library.
impl CompanionService {
    pub(crate) fn list_catalog_brands(&self) -> InventoryResult<Vec<CatalogBrandSummary>> {
        self.require_bound_authority()?;
        open_filament_database::list_catalog_brands()
    }

    pub(crate) fn preview_catalog_brand(&self, slug: &str) -> InventoryResult<CatalogBrandPreview> {
        self.require_bound_authority()?;
        let brand = load_catalog_brand(slug)?;
        self.require_bound_authority()?;
        FilamentDatabase::open(self.database_path())?.preview_catalog_brand(&brand)
    }

    pub(crate) fn add_catalog_brand(
        &self,
        slug: &str,
        previewed_version: &str,
    ) -> InventoryResult<CatalogBrandAddResult> {
        self.require_bound_authority()?;
        let brand = load_catalog_brand(slug)?;
        self.add_loaded_catalog_brand(&brand, previewed_version)
    }

    fn add_loaded_catalog_brand(
        &self,
        brand: &BrandCatalog,
        previewed_version: &str,
    ) -> InventoryResult<CatalogBrandAddResult> {
        self.with_authoritative_database(|db| db.add_catalog_brand(brand, previewed_version))
    }
}

async fn run<T: Send + 'static>(
    state: &AppState,
    task: impl FnOnce(CompanionService) -> InventoryResult<T> + Send + 'static,
) -> Result<T, String> {
    let db_path = state.db_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        task(CompanionService::new_bound_to_current_library(db_path))
            .map_err(inventory_error_to_command_string)
    })
    .await
    .map_err(|error| crate::app_error::internal_command_error("Catalog brand task", error))?
}

#[tauri::command]
pub(crate) async fn list_catalog_brands(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<CatalogBrandSummary>, String> {
    run(&state, |service| service.list_catalog_brands()).await
}

#[tauri::command]
pub(crate) async fn preview_catalog_brand(
    state: tauri::State<'_, AppState>,
    slug: String,
) -> Result<CatalogBrandPreview, String> {
    run(&state, move |service| service.preview_catalog_brand(&slug)).await
}

#[tauri::command]
pub(crate) async fn add_catalog_brand(
    state: tauri::State<'_, AppState>,
    slug: String,
    version: String,
) -> Result<CatalogBrandAddResult, String> {
    run(&state, move |service| {
        service.add_catalog_brand(&slug, &version)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::database_result::InventoryError;
    use crate::backend::open_filament_database::BrandColor;
    use crate::companion_session::random_hex_token;

    struct Library(std::path::PathBuf);

    impl Library {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("catalog-brand-{}", random_hex_token(16)));
            std::fs::create_dir(&path).unwrap();
            let library = Self(path);
            library.open().apply_schema().unwrap();
            library
        }

        fn path(&self) -> String {
            self.0.join("library.db").to_string_lossy().into_owned()
        }

        fn open(&self) -> FilamentDatabase {
            FilamentDatabase::open(self.path()).unwrap()
        }

        fn spectrum_rows(&self) -> i64 {
            self.open()
                .connection()
                .query_row(
                    "SELECT COUNT(*) FROM filament_master_list WHERE vendor = 'Spectrum'",
                    [],
                    |row| row.get(0),
                )
                .unwrap()
        }
    }

    impl Drop for Library {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn brand() -> BrandCatalog {
        BrandCatalog {
            slug: "spectrum".to_string(),
            name: "Spectrum".to_string(),
            version: "1".to_string(),
            colors: vec![BrandColor {
                material: "PLA".to_string(),
                series: "PLA".to_string(),
                color_name: "Red".to_string(),
                hex_color: None,
                default_weight: 1000,
            }],
            left_out_count: 0,
        }
    }

    fn assert_forbidden<T: std::fmt::Debug>(result: InventoryResult<T>) {
        assert!(
            matches!(
                result,
                Err(InventoryError::InvalidOperation {
                    code: "common.forbidden",
                    ..
                })
            ),
            "{result:?}"
        );
    }

    #[test]
    fn a_brand_is_added_to_the_authoritative_library() {
        let library = Library::new();
        let service = CompanionService::new_bound_to_current_library(library.path());
        let result = service.add_loaded_catalog_brand(&brand(), "1").unwrap();
        assert_eq!(result.added_count, 1);
        assert_eq!(library.spectrum_rows(), 1);
    }

    #[test]
    fn a_client_cannot_read_or_add_brands_in_its_shadow_library() {
        let library = Library::new();
        library
            .open()
            .set_setting("library_sync_mode", "CLIENT")
            .unwrap();
        let service = CompanionService::new_bound_to_current_library(library.path());
        // None of these may reach the network.
        assert_forbidden(service.list_catalog_brands());
        assert_forbidden(service.preview_catalog_brand("spectrum"));
        assert_forbidden(service.add_catalog_brand("spectrum", "1"));
        assert_forbidden(service.add_loaded_catalog_brand(&brand(), "1"));
        assert_eq!(library.spectrum_rows(), 0);
    }

    #[test]
    fn a_library_that_changed_during_the_download_is_left_alone() {
        let library = Library::new();
        let service = CompanionService::new_bound_to_current_library(library.path());
        library
            .open()
            .set_setting("library_sync_library_id", "another-library")
            .unwrap();
        assert_forbidden(service.add_loaded_catalog_brand(&brand(), "1"));
        assert_eq!(library.spectrum_rows(), 0);
    }
}
