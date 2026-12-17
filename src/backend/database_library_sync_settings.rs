use rusqlite::Connection;

use super::database_ids::new_id;
use super::database_library_sync_auth::clear_library_sync_client_auth_state;
use super::database_library_sync_cache::{
    CACHED_ACTIVE_LOANS_KEY, DASHBOARD_SNAPSHOT_KEY, SNAPSHOT_CAPTURED_AT_KEY,
};
use super::database_library_sync_models::{
    LibrarySyncCacheDomain, LibrarySyncIdentity, LibrarySyncPageStatusRow, LibrarySyncSettingsRow,
};
use super::database_low_stock_policy::{load_low_stock_policy, save_low_stock_policy};
use super::database_result::InventoryResult;
use super::database_settings::{delete_setting, get_setting, set_setting};
use super::library_sync_defaults::{default_library_sync_device_name, normalize_library_sync_mode};

const LIBRARY_SYNC_HOST_CACHE_KEYS: &[&str] = &[
    super::database_library_sync_cache::LOAN_REQUEST,
    super::database_library_sync_cache::SAVED_ACTIVE_LOANS_REQUEST,
    super::database_library_sync_cache::SAVED_LOAN_HISTORY_REQUEST,
    super::database_library_sync_cache::PRINTER_REQUEST,
    super::database_library_sync_cache::SAVED_PRINTER_REQUEST,
    super::database_library_sync_cache::SUMMARY_KEY,
    super::database_library_sync_cache::SUMMARY_REQUEST,
    super::database_library_sync_cache::SAVED_SUMMARY_REQUEST,
    super::database_library_sync_cache::SAVED_DASHBOARD_REQUEST,
    super::database_loan_workspace::CACHED_COUNTS,
    super::database_library_sync_cache::LOAN_SPOOL_EPOCH,
    super::database_library_sync_cache::COMPACTED_LOAN_SPOOL_EPOCH,
    SNAPSHOT_CAPTURED_AT_KEY,
    DASHBOARD_SNAPSHOT_KEY,
    "library_sync_cached_spools_json",
    "library_sync_cached_locations_json",
    "library_sync_cached_printers_json",
    "library_sync_cached_loans_json",
    CACHED_ACTIVE_LOANS_KEY,
    "library_sync_cached_consumption_json",
    "library_sync_cached_wishlist_json",
];

fn library_mode(conn: &Connection) -> InventoryResult<String> {
    Ok(normalize_library_sync_mode(
        get_setting(conn, "library_sync_mode")?.as_deref(),
    ))
}

fn library_device_name(conn: &Connection) -> InventoryResult<String> {
    Ok(trimmed_setting(conn, "library_sync_device_name")?
        .unwrap_or_else(default_library_sync_device_name))
}

pub(crate) fn library_sync_identity(conn: &Connection) -> InventoryResult<LibrarySyncIdentity> {
    Ok(LibrarySyncIdentity {
        library_id: get_library_sync_library_id(conn)?,
        mode: library_mode(conn)?,
        device_name: library_device_name(conn)?,
    })
}

pub(crate) fn get_library_sync_page_status(
    conn: &Connection,
) -> InventoryResult<LibrarySyncPageStatusRow> {
    let mode = library_mode(conn)?;
    let library_id = get_library_sync_library_id(conn)?;
    let host_base_url = get_setting(conn, "library_sync_host_base_url")?
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty());
    let target_generation = library_sync_target_generation(conn)?;
    let host_device_name = trimmed_setting(conn, "library_sync_host_device_name")?;
    let client_auth_paired = trimmed_setting(conn, "library_sync_client_auth_configured")?
        .is_some()
        || trimmed_setting(conn, "library_sync_client_session_id")?.is_some();
    Ok(LibrarySyncPageStatusRow {
        mode,
        library_id,
        host_base_url,
        target_generation,
        host_device_name,
        client_auth_paired,
    })
}

pub(crate) fn get_library_sync_settings(
    conn: &Connection,
) -> InventoryResult<LibrarySyncSettingsRow> {
    read_library_sync_settings(conn, None, None, None, None)
}

pub(crate) fn read_library_sync_settings(
    conn: &Connection,
    domains: Option<&[LibrarySyncCacheDomain]>,
    expected_generation: Option<u64>,
    fetched_snapshot_at: Option<&str>,
    fetched_request: Option<i64>,
) -> InventoryResult<LibrarySyncSettingsRow> {
    use LibrarySyncCacheDomain::*;
    let LibrarySyncPageStatusRow {
        mode,
        library_id,
        host_base_url,
        target_generation,
        host_device_name,
        client_auth_paired,
    } = get_library_sync_page_status(conn)?;
    // The identity and selected caches share a SQLite read transaction.
    // On a target switch, return only the replacement settings so the UI can retry.
    let target_matches = expected_generation.is_none_or(|expected| expected == target_generation);
    let domains = if !target_matches {
        Some(&[][..])
    } else {
        domains
    };
    let includes = |domain| domains.is_none_or(|selected| selected.contains(&domain));
    let device_name = library_device_name(conn)?;
    let client_auth_paired_at = trimmed_setting(conn, "library_sync_client_auth_paired_at")?;
    let client_auth_expires_at = trimmed_setting(conn, "library_sync_client_auth_expires_at")?;
    let last_checked_at = trimmed_setting(conn, "library_sync_last_checked_at")?;
    let last_reachable_at = trimmed_setting(conn, "library_sync_last_reachable_at")?;
    let last_validation_message = trimmed_setting(conn, "library_sync_last_validation_message")?;
    let (low_stock_policy, low_stock_policy_valid) = match load_low_stock_policy(conn) {
        Ok(policy) => (policy, true),
        Err(rusqlite::Error::FromSqlConversionFailure(_, _, _)) => (Default::default(), false),
        Err(error) => return Err(error.into()),
    };
    // Read the full summary only if another successful request overtook this
    // view. Pre-sequence snapshots keep the timestamp fallback.
    let newer_snapshot = if !target_matches {
        false
    } else if let Some(request) = fetched_request {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM settings WHERE key=?1 AND CAST(value AS INTEGER)>?2)",
            rusqlite::params![
                super::database_library_sync_cache::SAVED_SUMMARY_REQUEST,
                request
            ],
            |row| row.get(0),
        )?
    } else if let Some(fetched) = fetched_snapshot_at {
        get_setting(conn, SNAPSHOT_CAPTURED_AT_KEY)?.is_some_and(|saved| saved.as_str() > fetched)
    } else {
        false
    };
    let dashboard = domains.is_some_and(|selected| selected.contains(&DashboardStock));
    let compact = selected_cache(conn, dashboard, DASHBOARD_SNAPSHOT_KEY)?;
    let legacy_dashboard = dashboard && compact.is_none();
    let cached_snapshot = match compact {
        Some(snapshot) => Some(snapshot),
        None => selected_cache(
            conn,
            includes(Snapshot) || newer_snapshot || legacy_dashboard,
            "library_sync_cached_snapshot_json",
        )?,
    };
    let mut cached_spools: Option<
        super::database_library_sync_models::LibrarySyncCachedSpoolListRow,
    > = selected_cache(
        conn,
        includes(Spools) || legacy_dashboard,
        "library_sync_cached_spools_json",
    )?;
    if let Some(cache) = &mut cached_spools {
        super::database_library_sync_cache::apply_cached_loan_spool_changes(
            conn,
            &mut cache.rows,
            0,
        )?;
    }
    let cached_printers = selected_cache(
        conn,
        includes(Printers),
        "library_sync_cached_printers_json",
    )?;
    let cached_active_loans = selected_cache(conn, includes(ActiveLoans), CACHED_ACTIVE_LOANS_KEY)?;
    // Older clients may only have the full loan history.
    let read_history =
        includes(LoanHistory) || (includes(ActiveLoans) && cached_active_loans.is_none());
    let cached_loans = selected_cache(conn, read_history, "library_sync_cached_loans_json")?;
    let cached_consumption = selected_cache(
        conn,
        domains.is_none(),
        "library_sync_cached_consumption_json",
    )?;
    let cached_wishlist = selected_cache(
        conn,
        includes(Wishlist),
        "library_sync_cached_wishlist_json",
    )?;

    Ok(LibrarySyncSettingsRow {
        mode,
        device_name,
        library_id,
        host_base_url,
        target_generation,
        host_device_name,
        client_auth_paired,
        client_auth_paired_at,
        client_auth_expires_at,
        last_checked_at,
        last_reachable_at,
        last_validation_message,
        low_stock_policy,
        low_stock_policy_valid,
        cached_snapshot,
        cached_spools,
        cached_printers,
        cached_loans,
        cached_active_loans,
        cached_consumption,
        cached_wishlist,
    })
}

pub(crate) fn get_library_sync_library_id(conn: &Connection) -> InventoryResult<String> {
    match trimmed_setting(conn, "library_sync_library_id")? {
        Some(value) => Ok(value),
        None => {
            let next = new_id();
            set_setting(conn, "library_sync_library_id", &next)?;
            Ok(next)
        }
    }
}

pub(crate) fn write_library_device_name(conn: &Connection, name: &str) -> InventoryResult<String> {
    let name = name.trim();
    let normalized = if name.is_empty() {
        default_library_sync_device_name()
    } else {
        name.chars().take(120).collect()
    };
    set_setting(conn, "library_sync_device_name", &normalized)?;
    Ok(normalized)
}

pub(crate) fn save_library_sync_settings(
    conn: &Connection,
    settings: &LibrarySyncSettingsRow,
) -> InventoryResult<LibrarySyncSettingsRow> {
    let low_stock_policy = if settings.low_stock_policy_valid {
        Some(
            settings
                .low_stock_policy
                .clone()
                .normalized()
                .map_err(
                    |error| super::database_result::InventoryError::InvalidOperation {
                        code: "low_stock_policy.invalid",
                        message: error.to_string(),
                    },
                )?,
        )
    } else {
        None
    };
    let mode = normalize_library_sync_mode(Some(settings.mode.as_str()));
    let library_id = settings
        .library_id
        .trim()
        .to_string()
        .chars()
        .take(160)
        .collect::<String>();
    let safe_library_id = if library_id.is_empty() {
        new_id()
    } else {
        library_id
    };
    let host_base_url = settings
        .host_base_url
        .as_deref()
        .map(str::trim)
        .map(|value| value.trim_end_matches('/'))
        .filter(|value| !value.is_empty())
        .map(|value| value.to_string());
    let host_device_name = settings
        .host_device_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.chars().take(120).collect::<String>());
    let previous_host_base_url = get_setting(conn, "library_sync_host_base_url")?
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty());
    let previous_library_id = trimmed_setting(conn, "library_sync_library_id")?;
    let previous_mode =
        normalize_library_sync_mode(get_setting(conn, "library_sync_mode")?.as_deref());
    let target_changed = previous_mode != mode
        || previous_host_base_url != host_base_url
        || previous_library_id.as_deref() != Some(safe_library_id.as_str());

    if target_changed {
        super::database_studio_profiles::clear_sources(conn)?;
        set_library_sync_target_generation(conn, next_library_sync_target_generation(conn)?)?;
    }

    set_setting(conn, "library_sync_mode", &mode)?;
    write_library_device_name(conn, &settings.device_name)?;
    set_setting(conn, "library_sync_library_id", &safe_library_id)?;
    if let Some(low_stock_policy) = low_stock_policy {
        save_low_stock_policy(conn, low_stock_policy)?;
    }

    if mode == "CLIENT" {
        save_optional_setting(conn, "library_sync_host_base_url", host_base_url.as_deref())?;
        save_optional_setting(
            conn,
            "library_sync_host_device_name",
            host_device_name.as_deref(),
        )?;
        if target_changed {
            clear_library_sync_client_auth_state(conn)?;
            // Every cached read is scoped to exactly one Host library. The
            // enclosing settings transaction clears them together with auth so
            // an offline replacement target can never inherit Host A's data.
            clear_library_sync_host_caches(conn)?;
        }
    } else {
        delete_setting(conn, "library_sync_host_base_url")?;
        delete_setting(conn, "library_sync_host_device_name")?;
        delete_setting(conn, "library_sync_last_checked_at")?;
        delete_setting(conn, "library_sync_last_reachable_at")?;
        delete_setting(conn, "library_sync_last_validation_message")?;
        clear_library_sync_host_caches(conn)?;
        clear_library_sync_client_auth_state(conn)?;
    }

    get_library_sync_settings(conn)
}

pub(super) fn next_library_sync_target_generation(conn: &Connection) -> InventoryResult<u64> {
    library_sync_target_generation(conn)?
        .checked_add(1)
        .ok_or_else(|| {
            super::database_result::InventoryError::Db(
                "Library sync target generation is exhausted.".into(),
            )
        })
}

pub(super) fn set_library_sync_target_generation(
    conn: &Connection,
    generation: u64,
) -> InventoryResult<()> {
    set_setting(
        conn,
        "library_sync_target_generation",
        &generation.to_string(),
    )
}

fn library_sync_target_generation(conn: &Connection) -> InventoryResult<u64> {
    match trimmed_setting(conn, "library_sync_target_generation")? {
        Some(value) => value.parse::<u64>().map_err(|_| {
            super::database_result::InventoryError::Db(
                "Library sync target generation is invalid.".to_string(),
            )
        }),
        None => Ok(0),
    }
}

fn clear_library_sync_host_caches(conn: &Connection) -> InventoryResult<()> {
    super::database_library_sync_cache::clear_cached_loan_spool_changes(conn)?;
    for key in LIBRARY_SYNC_HOST_CACHE_KEYS {
        delete_setting(conn, key)?;
    }
    Ok(())
}

fn trimmed_setting(conn: &Connection, key: &str) -> InventoryResult<Option<String>> {
    Ok(get_setting(conn, key)?
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty()))
}

fn selected_cache<T>(conn: &Connection, selected: bool, key: &str) -> InventoryResult<Option<T>>
where
    T: serde::de::DeserializeOwned,
{
    if !selected {
        return Ok(None);
    }
    Ok(get_setting(conn, key)?.and_then(|value| serde_json::from_str::<T>(&value).ok()))
}

fn save_optional_setting(conn: &Connection, key: &str, value: Option<&str>) -> InventoryResult<()> {
    match value {
        Some(value) => set_setting(conn, key, value),
        None => delete_setting(conn, key),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::filament_database::FilamentDatabase;

    #[test]
    fn dashboard_cache_selection_only_reads_requested_domains_and_legacy_fallback() {
        use LibrarySyncCacheDomain::*;
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        let conn = db.connection();
        for key in LIBRARY_SYNC_HOST_CACHE_KEYS {
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, X'FF')",
                [key],
            )
            .unwrap();
        }
        assert!(db.get_library_sync_settings_for_domains(&[]).is_ok());
        assert!(db.get_library_sync_settings_for_domains(&[Spools]).is_err());
        let rows = r#"{"captured_at":"cached","rows":[]}"#;
        set_setting(conn, CACHED_ACTIVE_LOANS_KEY, rows).unwrap();
        let active = db
            .get_library_sync_settings_for_domains(&[ActiveLoans])
            .unwrap();
        assert!(active.cached_active_loans.is_some());
        assert!(active.cached_loans.is_none());
        delete_setting(conn, CACHED_ACTIVE_LOANS_KEY).unwrap();
        set_setting(conn, "library_sync_cached_loans_json", rows).unwrap();
        let historical = db
            .get_library_sync_settings_for_domains(&[ActiveLoans])
            .unwrap();
        assert!(historical.cached_active_loans.is_none());
        assert!(historical.cached_loans.is_some());
    }

    #[test]
    fn compact_dashboard_cache_survives_other_summary_reads_and_is_scoped_to_the_target() {
        use super::super::database_library_sync_models::LibrarySyncCachedSnapshotRow;
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        let mut target = db.get_library_sync_settings().unwrap();
        target.mode = "CLIENT".into();
        target.host_base_url = Some("http://a.local".into());
        let generation = db
            .save_library_sync_settings(&target)
            .unwrap()
            .target_generation;
        let mut summary = LibrarySyncCachedSnapshotRow {
            client_request: None,
            captured_at: "time-a".into(),
            app_version: None,
            build_number: None,
            library_id: target.library_id.clone(),
            device_name: "A".into(),
            sync_mode: "HOST".into(),
            inventory: db.inventory_overview().unwrap(),
            total_spools: 0,
            in_use: 0,
            low_stock: 0,
            active_loans: 0,
            printers: 0,
            dashboard_stock: Some(Default::default()),
        };
        db.save_library_sync_host_snapshot(summary.clone(), true)
            .unwrap();
        summary.dashboard_stock = None;
        summary.captured_at = "time-b".into();
        db.save_library_sync_cached_snapshot(&summary).unwrap();
        db.connection().execute("INSERT OR REPLACE INTO settings(key,value) VALUES ('library_sync_cached_spools_json', X'FF')", []).unwrap();
        let read = || {
            db.get_library_sync_settings_at_generation(
                &[LibrarySyncCacheDomain::DashboardStock],
                Some(generation),
                None,
            )
        };
        let stats = db
            .get_library_sync_settings_at_generation(
                &[LibrarySyncCacheDomain::Snapshot],
                Some(generation),
                None,
            )
            .unwrap();
        assert!(stats.cached_spools.is_none());
        assert_eq!(
            stats.cached_snapshot.unwrap().inventory.owned_on_hand_grams,
            Some(0)
        );
        let cached = read().unwrap();
        assert!(cached.cached_spools.is_none());
        let compact = cached.cached_snapshot.unwrap();
        assert_eq!(compact.captured_at, "time-a");
        db.save_library_sync_host_snapshot(summary, true).unwrap();
        assert!(read().is_err(), "an older Host uses the legacy spool cache");
        db.save_library_sync_host_snapshot(compact, true).unwrap();
        target.host_base_url = Some("http://b.local".into());
        db.save_library_sync_settings(&target).unwrap();
        assert!(read().unwrap().cached_snapshot.is_none());
        target.host_base_url = Some("http://a.local".into());
        db.save_library_sync_settings(&target).unwrap();
        let current = db
            .get_library_sync_settings_for_domains(&[LibrarySyncCacheDomain::DashboardStock])
            .unwrap();
        assert_ne!(current.target_generation, generation);
        assert!(current.cached_snapshot.is_none() && current.cached_spools.is_none());
        assert!(get_setting(db.connection(), DASHBOARD_SNAPSHOT_KEY)
            .unwrap()
            .is_none());
    }

    #[test]
    fn overlapping_summary_responses_keep_each_views_latest_successful_request() {
        use super::super::database_library_sync_models::LibrarySyncCachedSnapshotRow;
        use LibrarySyncCacheDomain::{DashboardStock, Snapshot};
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        let library_id = db.get_library_sync_library_id().unwrap();
        let base = LibrarySyncCachedSnapshotRow {
            client_request: None,
            captured_at: "2026-12-01 12:00:00".into(),
            app_version: None,
            build_number: None,
            library_id,
            device_name: "Host".into(),
            sync_mode: "HOST".into(),
            inventory: Default::default(),
            total_spools: 0,
            in_use: 0,
            low_stock: 0,
            active_loans: 0,
            printers: 0,
            dashboard_stock: None,
        };
        let reply = |order: i64, with_stock: bool| LibrarySyncCachedSnapshotRow {
            client_request: Some(order),
            active_loans: order,
            dashboard_stock: with_stock.then(Default::default),
            ..base.clone()
        };
        let begin = || db.begin_summary_request().unwrap();
        let finish = |id, dashboard, stock| {
            db.finish_summary_request(reply(id, stock), dashboard, id)
                .unwrap()
        };
        let cached = |domain| {
            db.get_library_sync_settings_for_domains(&[domain])
                .unwrap()
                .cached_snapshot
                .unwrap()
        };
        let old_dashboard = begin();
        let new_dashboard = begin();
        let plain = begin();
        let _failed = begin();
        finish(plain, false, false);
        let compact = finish(new_dashboard, true, true);
        assert_eq!(finish(old_dashboard, true, false), compact);
        assert_eq!(cached(DashboardStock), compact);
        assert_eq!(cached(Snapshot), reply(plain, false));

        // A legacy Dashboard response has no projection of its own.
        let old_legacy = begin();
        let newer_plain = begin();
        let plain_reply = finish(newer_plain, false, false);
        assert_eq!(finish(old_legacy, true, false), plain_reply);
        assert_eq!(cached(DashboardStock), plain_reply);

        let older_plain = begin();
        let delayed_compact = begin();
        let legacy = begin();
        let legacy_snapshot = finish(legacy, true, false);
        assert_eq!(finish(delayed_compact, true, true), legacy_snapshot);
        assert_eq!(finish(older_plain, false, false), legacy_snapshot);
        assert_eq!(cached(DashboardStock), legacy_snapshot);
        assert_eq!(cached(Snapshot), legacy_snapshot);
        assert!(get_setting(db.connection(), DASHBOARD_SNAPSHOT_KEY)
            .unwrap()
            .is_none());

        let pending = begin();
        let failed_save = begin();
        db.connection().execute_batch(
            "CREATE TEMP TRIGGER reject_summary BEFORE INSERT ON settings
             WHEN NEW.key='library_sync_cached_snapshot_json' BEGIN SELECT RAISE(ABORT,'test'); END;"
        ).unwrap();
        assert!(db
            .finish_summary_request(reply(failed_save, true), true, failed_save)
            .is_err());
        assert_eq!(cached(DashboardStock), legacy_snapshot);
        db.connection()
            .execute_batch("DROP TRIGGER reject_summary")
            .unwrap();
        let recovered = finish(pending, true, true);
        assert_eq!(cached(DashboardStock), recovered);
        assert_eq!(cached(Snapshot), reply(pending, false));

        let mut settings = db.get_library_sync_settings().unwrap();
        settings.mode = "CLIENT".into();
        settings.host_base_url = Some("http://replacement.local".into());
        db.save_library_sync_settings(&settings).unwrap();
        let fresh = begin();
        assert_eq!(finish(fresh, true, true), reply(fresh, true));
        assert_eq!(cached(DashboardStock), reply(fresh, true));
    }

    #[test]
    fn settings_refresh_skips_unneeded_payloads_and_rejects_old_generations() {
        use LibrarySyncCacheDomain::{Printers, Spools};
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        let conn = db.connection();
        let mut target = db.get_library_sync_settings().unwrap();
        target.mode = "CLIENT".into();
        target.host_base_url = Some("http://a.local".into());
        let generation = db
            .save_library_sync_settings(&target)
            .unwrap()
            .target_generation;
        for key in [
            "library_sync_cached_snapshot_json",
            "library_sync_cached_spools_json",
        ] {
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, X'FF')",
                [key],
            )
            .unwrap();
        }
        set_setting(conn, SNAPSHOT_CAPTURED_AT_KEY, "2026-11-01 12:00:00").unwrap();
        let read = |domains: &[LibrarySyncCacheDomain], expected, fetched| {
            db.get_library_sync_settings_at_generation(domains, Some(expected), fetched)
        };
        assert!(read(&[], generation, Some("2026-11-01 12:00:00")).is_ok());
        assert!(read(&[Printers], generation, None).is_ok());
        assert!(read(&[Spools], generation, None).is_err());
        // A stale Host summary is the only successful read that needs the saved summary.
        assert!(read(&[], generation, Some("2026-11-01 11:59:59")).is_err());
        set_setting(
            conn,
            super::super::database_library_sync_cache::SAVED_SUMMARY_REQUEST,
            "10",
        )
        .unwrap();
        let after = |expected, request, captured_at| {
            db.get_library_sync_settings_after_summary(
                &[],
                Some(expected),
                Some(captured_at),
                Some(request),
            )
        };
        assert!(after(generation, 10, "2000-01-01").is_ok());
        assert!(after(generation, 9, "2099-01-01").is_err());
        assert!(after(generation - 1, 9, "2099-01-01").is_ok());
        let replacement = read(&[Spools], generation - 1, Some("older")).unwrap();
        assert_eq!(replacement.target_generation, generation);
        assert!(replacement.cached_spools.is_none());
        target.host_base_url = Some("http://b.local".into());
        db.save_library_sync_settings(&target).unwrap();
        assert!(get_setting(conn, SNAPSHOT_CAPTURED_AT_KEY)
            .unwrap()
            .is_none());
    }

    #[test]
    fn page_status_never_reads_a_host_cache_setting() {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        for key in LIBRARY_SYNC_HOST_CACHE_KEYS {
            // Reading this as a settings string fails before JSON decoding.
            db.connection()
                .execute(
                    "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, X'FF')",
                    [key],
                )
                .unwrap();
            assert!(get_setting(db.connection(), key).is_err());
        }
        assert!(db.get_library_sync_settings().is_err());
        assert_eq!(
            db.get_library_sync_page_status().unwrap().mode,
            "STANDALONE"
        );
    }
}
