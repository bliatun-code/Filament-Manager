use crate::backend::filament_database::{PrinterOverviewRow, SpoolWithMasterRow, WishlistItemRow};
use crate::library_sync_host_client::get_library_sync_host_json_authenticated_for_target;
use crate::library_sync_models::{LibrarySyncCachedLoanList, LibrarySyncSpoolSnapshot};
use crate::library_sync_target_guard::{with_current_library_sync_target, LibrarySyncTargetGuard};
use crate::state::AppState;

pub(crate) fn refresh_library_sync_spool_cache(state: &AppState, target: &LibrarySyncTargetGuard) {
    let _ = fetch_and_cache_library_sync_spools(state, target, 2_500);
}

pub(crate) fn fetch_and_cache_library_sync_spools(
    state: &AppState,
    target: &LibrarySyncTargetGuard,
    page_size: usize,
) -> Result<LibrarySyncSpoolSnapshot, String> {
    for _ in 0..2 {
        let epoch = with_current_library_sync_target(state, target, |engine| {
            engine.cached_loan_spool_epoch()
        })?;
        let mut rows = read_library_sync_spools(state, target, page_size)?;
        let snapshot = with_current_library_sync_target(state, target, |engine| {
            if !engine.reconcile_cached_loan_spool_changes(&mut rows, epoch)? {
                return Ok(None);
            }
            // A failed local save does not invalidate reconciled live rows.
            let captured_at = engine.save_library_sync_cached_spools(&rows).ok();
            Ok(Some(LibrarySyncSpoolSnapshot { captured_at, rows }))
        })?;
        if let Some(snapshot) = snapshot {
            return Ok(snapshot);
        }
    }
    Err("Inventory changed during refresh.".into())
}

fn read_library_sync_spools(
    state: &AppState,
    target: &LibrarySyncTargetGuard,
    page_size: usize,
) -> Result<Vec<SpoolWithMasterRow>, String> {
    let rows = read_consistent_pages(
        page_size,
        500_000 / page_size,
        |offset| {
            get_library_sync_host_json_authenticated_for_target::<Vec<SpoolWithMasterRow>>(
                state,
                &format!("/api/v1/library/spools?limit={page_size}&offset={offset}"),
                target,
            )
        },
        || {
            let revision = crate::library_revision_commands::read_target_revisions(state, target)?;
            Ok((revision.inventory, revision.catalog))
        },
    )?;
    let mut ids = std::collections::HashSet::with_capacity(rows.len());
    if !rows.iter().all(|row| ids.insert(&row.spool.id)) {
        return Err("Host spool pagination repeated a spool id.".into());
    }
    Ok(rows)
}

fn read_consistent_pages<T>(
    page_size: usize,
    max_pages: usize,
    mut read_page: impl FnMut(usize) -> Result<Vec<T>, String>,
    mut read_revision: impl FnMut() -> Result<(i64, i64), String>,
) -> Result<Vec<T>, String> {
    let first = read_page(0)?;
    if first.len() < page_size {
        return Ok(first);
    }
    drop(first);
    // Include page zero in the revision bracket. A retry always starts from scratch.
    let mut before = read_revision()?;
    for _ in 0..2 {
        let mut rows = Vec::new();
        for page_index in 0..max_pages {
            let page = read_page(rows.len())?;
            let complete = page.len() < page_size;
            rows.extend(page);
            if complete {
                let after = read_revision()?;
                if before == after {
                    return Ok(rows);
                }
                before = after;
                break;
            }
            if page_index + 1 == max_pages {
                return Err("Spool pagination did not finish.".into());
            }
        }
    }
    Err("Inventory changed during pagination.".into())
}

pub(crate) fn refresh_library_sync_printer_cache(
    state: &AppState,
    target: &LibrarySyncTargetGuard,
) {
    let _ = fetch_and_cache_library_sync_printers(state, target);
}

pub(crate) fn fetch_and_cache_library_sync_printers(
    state: &AppState,
    target: &LibrarySyncTargetGuard,
) -> Result<Vec<PrinterOverviewRow>, String> {
    let request =
        with_current_library_sync_target(state, target, |engine| engine.begin_printer_request())?;
    let rows = get_library_sync_host_json_authenticated_for_target(
        state,
        "/api/v1/library/printers",
        target,
    )?;
    with_current_library_sync_target(state, target, |engine| {
        engine.finish_printer_request(rows, request)
    })
}

pub(crate) const LOAN_HISTORY_LIMIT: i64 = 2000;
pub(crate) const ACTIVE_LOAN_LIMIT: i64 = 2500;

pub(crate) fn fetch_and_cache_library_sync_loans(
    state: &AppState,
    target: &LibrarySyncTargetGuard,
    active_only: bool,
    limit: i64,
) -> Result<LibrarySyncCachedLoanList, String> {
    let limit = limit.clamp(1, ACTIVE_LOAN_LIMIT);
    let cache_limit = if active_only {
        ACTIVE_LOAN_LIMIT
    } else {
        LOAN_HISTORY_LIMIT
    };
    let request = if limit == cache_limit {
        Some(with_current_library_sync_target(state, target, |engine| {
            engine.begin_loan_request()
        })?)
    } else {
        None
    };
    let path = format!(
        "/api/v1/library/loans?include_returned={}&direction=ALL&limit={limit}",
        !active_only
    );
    let rows = get_library_sync_host_json_authenticated_for_target(state, &path, target)?;
    with_current_library_sync_target(state, target, |engine| {
        engine.finish_loan_request(rows, active_only, request)
    })
}

pub(crate) fn refresh_library_sync_loan_cache(state: &AppState, target: &LibrarySyncTargetGuard) {
    let _ = fetch_and_cache_library_sync_loans(state, target, true, ACTIVE_LOAN_LIMIT);
    let _ = fetch_and_cache_library_sync_loans(state, target, false, LOAN_HISTORY_LIMIT);
}

pub(crate) fn refresh_library_sync_wishlist_cache(
    state: &AppState,
    target: &LibrarySyncTargetGuard,
) {
    let rows: Result<Vec<WishlistItemRow>, String> =
        get_library_sync_host_json_authenticated_for_target(
            state,
            "/api/v1/library/wishlist?limit=500",
            target,
        );
    if let Ok(rows) = rows {
        let _ = with_current_library_sync_target(state, target, |engine| {
            engine.save_library_sync_cached_wishlist(&rows)
        });
    }
}

#[cfg(test)]
mod spool_page_tests {
    use super::read_consistent_pages;
    use std::cell::Cell;

    #[test]
    fn a_deleted_spool_between_pages_never_hides_the_next_spool() {
        let removed = Cell::new(false);
        let rows = read_consistent_pages(
            2,
            4,
            |offset| {
                if offset == 2 {
                    removed.set(true);
                }
                let current = if removed.get() {
                    &[2, 3, 4][..]
                } else {
                    &[1, 2, 3, 4][..]
                };
                Ok(current.iter().skip(offset).take(2).copied().collect())
            },
            || Ok((i64::from(removed.get()), 0)),
        )
        .unwrap();
        assert_eq!(rows, [2, 3, 4]);
    }

    #[test]
    fn unstable_catalog_fails_after_one_retry() {
        let mut catalog = 0;
        let rows = read_consistent_pages(
            2,
            4,
            |offset| Ok(if offset == 0 { vec![1, 2] } else { vec![] }),
            || {
                catalog += 1;
                Ok((0, catalog))
            },
        );
        assert!(rows.is_err());
        assert_eq!(catalog, 3);
    }

    #[test]
    fn single_page_including_an_empty_library_does_not_need_revision_support() {
        for rows in [vec![], vec![1]] {
            let read = read_consistent_pages(
                2,
                4,
                |offset| {
                    assert_eq!(offset, 0);
                    Ok(rows.clone())
                },
                || panic!("single-page read must not fetch revisions"),
            )
            .unwrap();
            assert_eq!(read, rows);
        }
    }
}
