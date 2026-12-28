use super::database_core::FilamentDatabase;
use super::database_result::InventoryResult;
use super::database_trusted_lan::{
    consume_trusted_lan_pairing as consume_trusted_lan_pairing_row,
    create_trusted_lan_paired_browser as create_trusted_lan_paired_browser_row,
    create_trusted_lan_pairing as create_trusted_lan_pairing_row,
    get_active_trusted_lan_paired_browser_by_device_token_hash as get_active_trusted_lan_paired_browser_by_device_token_hash_row,
    get_trusted_lan_paired_browser_by_id as get_trusted_lan_paired_browser_by_id_row,
    inherit_trusted_lan_read_only,
    list_trusted_lan_paired_browsers as list_trusted_lan_paired_browser_rows,
    revoke_all_trusted_lan_paired_browsers as revoke_all_trusted_lan_paired_browser_rows,
    revoke_trusted_lan_paired_browser as revoke_trusted_lan_paired_browser_row,
    set_trusted_lan_paired_browser_read_only as set_trusted_lan_paired_browser_read_only_row,
    touch_trusted_lan_paired_browser as touch_trusted_lan_paired_browser_row,
};
use super::database_trusted_lan_models::{TrustedLanPairedBrowserRow, TrustedLanSettingsRow};
use super::database_trusted_lan_settings::{
    get_trusted_lan_settings as get_trusted_lan_setting_rows,
    save_trusted_lan_settings as save_trusted_lan_setting_rows,
};

impl FilamentDatabase {
    pub fn get_trusted_lan_settings(&self) -> InventoryResult<TrustedLanSettingsRow> {
        self.with_read_transaction(|db| get_trusted_lan_setting_rows(db.connection()))
    }

    pub fn save_trusted_lan_settings(
        &self,
        settings: &TrustedLanSettingsRow,
    ) -> InventoryResult<()> {
        self.with_inventory_transaction(|conn| save_trusted_lan_setting_rows(conn, settings))
    }

    pub fn refresh_trusted_lan_interface(
        &self,
        observed_name: &str,
        observed_address: &str,
        new_name: String,
        new_address: String,
    ) -> InventoryResult<Option<TrustedLanSettingsRow>> {
        self.with_inventory_transaction(|conn| {
            let mut settings = get_trusted_lan_setting_rows(conn)?;
            if !settings.enabled
                || settings.selected_interface_name.as_deref() != Some(observed_name)
                || settings.selected_interface_address.as_deref() != Some(observed_address)
            {
                return Ok(None);
            }
            settings.selected_interface_name = Some(new_name);
            settings.selected_interface_address = Some(new_address);
            save_trusted_lan_setting_rows(conn, &settings)?;
            Ok(Some(settings))
        })
    }

    pub fn create_trusted_lan_pairing(
        &self,
        display_name: Option<&str>,
        pairing_token_hash: &str,
        expires_in_seconds: u64,
    ) -> InventoryResult<String> {
        create_trusted_lan_pairing_row(
            self.connection(),
            display_name,
            pairing_token_hash,
            expires_in_seconds,
        )
    }

    pub fn consume_trusted_lan_pairing(
        &self,
        pairing_token_hash: &str,
    ) -> InventoryResult<Option<Option<String>>> {
        consume_trusted_lan_pairing_row(self.connection(), pairing_token_hash)
    }

    pub fn create_trusted_lan_paired_browser(
        &self,
        display_name: Option<&str>,
        device_token_hash: &str,
        last_origin: Option<&str>,
    ) -> InventoryResult<TrustedLanPairedBrowserRow> {
        create_trusted_lan_paired_browser_row(
            self.connection(),
            display_name,
            device_token_hash,
            last_origin,
        )
    }

    pub fn set_trusted_lan_paired_browser_read_only(
        &self,
        browser_id: &str,
        read_only: bool,
    ) -> InventoryResult<()> {
        set_trusted_lan_paired_browser_read_only_row(self.connection(), browser_id, read_only)
    }

    pub fn inherit_trusted_lan_read_only(
        &self,
        browser_id: &str,
        previous_device_token_hash: &str,
    ) -> InventoryResult<()> {
        inherit_trusted_lan_read_only(self.connection(), browser_id, previous_device_token_hash)
    }

    /// Consumes a one-time pairing and creates its durable browser credential in one transaction.
    /// If browser creation fails, the token remains unused and can be retried safely.
    pub fn consume_trusted_lan_pairing_and_create_browser(
        &self,
        pairing_token_hash: &str,
        device_token_hash: &str,
        last_origin: Option<&str>,
    ) -> InventoryResult<Option<TrustedLanPairedBrowserRow>> {
        self.with_write_transaction(|db| {
            let Some(display_name) = db.consume_trusted_lan_pairing(pairing_token_hash)? else {
                return Ok(None);
            };
            db.create_trusted_lan_paired_browser(
                display_name.as_deref(),
                device_token_hash,
                last_origin,
            )
            .map(Some)
        })
    }

    pub fn get_trusted_lan_paired_browser_by_id(
        &self,
        browser_id: &str,
    ) -> InventoryResult<Option<TrustedLanPairedBrowserRow>> {
        get_trusted_lan_paired_browser_by_id_row(self.connection(), browser_id)
    }

    pub fn get_active_trusted_lan_paired_browser_by_device_token_hash(
        &self,
        device_token_hash: &str,
    ) -> InventoryResult<Option<TrustedLanPairedBrowserRow>> {
        get_active_trusted_lan_paired_browser_by_device_token_hash_row(
            self.connection(),
            device_token_hash,
        )
    }

    pub fn list_trusted_lan_paired_browsers(
        &self,
    ) -> InventoryResult<Vec<TrustedLanPairedBrowserRow>> {
        list_trusted_lan_paired_browser_rows(self.connection())
    }

    pub fn touch_trusted_lan_paired_browser(
        &self,
        browser_id: &str,
        last_origin: Option<&str>,
    ) -> InventoryResult<()> {
        touch_trusted_lan_paired_browser_row(self.connection(), browser_id, last_origin)
    }

    pub fn revoke_trusted_lan_paired_browser(&self, browser_id: &str) -> InventoryResult<()> {
        self.with_inventory_transaction(|conn| {
            revoke_trusted_lan_paired_browser_row(conn, browser_id)?;
            super::database_studio_profiles::clear_device(conn, browser_id.trim())
        })
    }

    pub fn revoke_all_trusted_lan_paired_browsers(&self) -> InventoryResult<usize> {
        self.with_inventory_transaction(|conn| {
            let count = revoke_all_trusted_lan_paired_browser_rows(conn)?;
            super::database_studio_profiles::clear_sources(conn)?;
            Ok(count)
        })
    }
}
