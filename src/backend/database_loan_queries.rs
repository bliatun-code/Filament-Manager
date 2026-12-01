use rusqlite::{params, Connection, OptionalExtension};

use super::database_loan_models::{ActiveSpoolLoanRow, LoanUsageByPersonRow, SpoolLoanDetailsRow};
use super::database_result::{InventoryError, InventoryResult};
use super::database_rows::{map_active_spool_loan_row, map_spool_loan_row_at};
use super::inventory_domain::{LoanDirection, SpoolStatus};
use super::loan_defaults::{
    loaned_spool_edit_blocked, normalize_loan_direction_filter, ACTIVE_LOAN_PREDICATE_SQL,
    ACTIVE_LOAN_PREDICATE_SQL_L, LOAN_DIRECTION_SELECT_SQL_L, LOAN_STATUS_SELECT_SQL_L,
    RETURNED_LOAN_PREDICATE_SQL_L,
};
use super::spool_defaults::normalize_spool_status;

pub(crate) fn spool_has_active_loan(conn: &Connection, spool_id: &str) -> InventoryResult<bool> {
    let exists: Option<i64> = conn
        .query_row(
            &format!(
                "SELECT 1
             FROM spool_loans
             WHERE spool_id = ?1
               AND {ACTIVE_LOAN_PREDICATE_SQL}
             LIMIT 1"
            ),
            params![spool_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(exists.is_some())
}

pub(crate) fn spool_is_outbound_loan_locked(
    conn: &Connection,
    spool_id: &str,
) -> InventoryResult<bool> {
    let status: Option<String> = conn
        .query_row(
            "SELECT status
             FROM filament_spools
             WHERE id = ?1
             LIMIT 1",
            params![spool_id],
            |row| row.get(0),
        )
        .optional()?;
    let status = status.ok_or(InventoryError::NotFound)?;
    let has_active_outbound_loan =
        find_active_spool_loan_for_direction(conn, spool_id, LoanDirection::Outbound.as_str())?
            .is_some();
    Ok(SpoolStatus::from_raw(Some(&status)) == SpoolStatus::Borrowed || has_active_outbound_loan)
}

pub(crate) fn ensure_spool_not_outbound_loan_locked(
    conn: &Connection,
    spool_id: &str,
) -> InventoryResult<()> {
    if spool_is_outbound_loan_locked(conn, spool_id)? {
        Err(loaned_spool_edit_blocked())
    } else {
        Ok(())
    }
}

fn active_outbound_loans_from_sql() -> String {
    format!(
        "FROM spool_loans l
         JOIN filament_spools s ON s.id = l.spool_id
         JOIN filament_master_list m ON m.id = s.master_id
         WHERE {LOAN_DIRECTION_SELECT_SQL_L} = 'OUTBOUND'
           AND {ACTIVE_LOAN_PREDICATE_SQL_L}
           AND s.deleted_at IS NULL"
    )
}

pub(crate) fn count_active_outbound_loans(conn: &Connection) -> InventoryResult<i64> {
    let sql = format!("SELECT COUNT(*) {}", active_outbound_loans_from_sql());
    Ok(conn.query_row(&sql, [], |row| row.get(0))?)
}

pub(crate) fn list_active_spool_loans(
    conn: &Connection,
) -> InventoryResult<Vec<ActiveSpoolLoanRow>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT
            l.id, l.spool_id, l.borrower_name,
            {LOAN_DIRECTION_SELECT_SQL_L} AS loan_direction,
            {LOAN_STATUS_SELECT_SQL_L} AS loan_status,
            COALESCE(NULLIF(l.counterparty_name, ''), l.borrower_name) AS counterparty_name,
            l.counterparty_contact, l.counterparty_note, l.grams_out, l.lent_note, l.lent_at,
            l.expected_return_at, l.returned_at, l.returned_grams, l.consumed_grams, l.return_note,
            s.status, s.remaining_g, s.spool_tare_weight_g,
            m.material, m.filament_name, m.color_name, m.vendor, m.hex_color
         {}
         ORDER BY l.lent_at DESC",
        active_outbound_loans_from_sql(),
    ))?;

    let rows = stmt.query_map([], map_active_spool_loan_row)?;
    let mut output = Vec::new();
    for row in rows {
        output.push(row?);
    }
    Ok(output)
}

pub(crate) fn find_active_spool_loan_for_direction(
    conn: &Connection,
    spool_id: &str,
    direction: &str,
) -> InventoryResult<Option<ActiveSpoolLoanRow>> {
    let loan_direction = LoanDirection::from_raw(Some(direction)).as_str();

    conn.query_row(
        &format!(
            "SELECT
            l.id, l.spool_id, l.borrower_name,
            {LOAN_DIRECTION_SELECT_SQL_L} AS loan_direction,
            {LOAN_STATUS_SELECT_SQL_L} AS loan_status,
            COALESCE(NULLIF(l.counterparty_name, ''), l.borrower_name) AS counterparty_name,
            l.counterparty_contact, l.counterparty_note, l.grams_out, l.lent_note, l.lent_at,
            l.expected_return_at, l.returned_at, l.returned_grams, l.consumed_grams, l.return_note,
            s.status, s.remaining_g, s.spool_tare_weight_g,
            m.material, m.filament_name, m.color_name, m.vendor, m.hex_color
         FROM spool_loans l
         JOIN filament_spools s ON s.id = l.spool_id
         JOIN filament_master_list m ON m.id = s.master_id
         WHERE l.spool_id = ?1
           AND {LOAN_DIRECTION_SELECT_SQL_L} = ?2
           AND {ACTIVE_LOAN_PREDICATE_SQL_L}
           AND s.deleted_at IS NULL
         LIMIT 1"
        ),
        params![spool_id, loan_direction],
        map_active_spool_loan_row,
    )
    .optional()
    .map_err(InventoryError::from)
}

pub(crate) fn list_loan_usage_by_person_for_direction(
    conn: &Connection,
    limit: i64,
    direction: Option<&str>,
) -> InventoryResult<Vec<LoanUsageByPersonRow>> {
    let direction_clause = match normalize_loan_direction_filter(direction).as_str() {
        "INBOUND" => format!("{LOAN_DIRECTION_SELECT_SQL_L} = 'INBOUND'"),
        "ALL" => "1 = 1".to_string(),
        _ => format!("{LOAN_DIRECTION_SELECT_SQL_L} = 'OUTBOUND'"),
    };
    let mut stmt = conn.prepare(&format!(
        "SELECT
            {LOAN_DIRECTION_SELECT_SQL_L} AS loan_direction,
            COALESCE(NULLIF(l.counterparty_name, ''), l.borrower_name) AS borrower_name,
            COALESCE(SUM(l.consumed_grams), 0) AS total_consumed_g,
            COALESCE(SUM(CASE WHEN {returned_loan_predicate} THEN 1 ELSE 0 END), 0) AS completed_loans,
            COALESCE(SUM(CASE
                WHEN {active_loan_predicate} AND s.id IS NOT NULL AND s.deleted_at IS NULL THEN 1
                ELSE 0
            END), 0) AS active_loans
         FROM spool_loans l
         LEFT JOIN filament_spools s ON s.id = l.spool_id
         WHERE {}
         GROUP BY
            {LOAN_DIRECTION_SELECT_SQL_L},
            COALESCE(NULLIF(l.counterparty_name, ''), l.borrower_name)
         HAVING total_consumed_g > 0
            OR completed_loans > 0
            OR active_loans > 0
         ORDER BY total_consumed_g DESC, borrower_name ASC
         LIMIT ?1",
        direction_clause,
        returned_loan_predicate = RETURNED_LOAN_PREDICATE_SQL_L,
        active_loan_predicate = ACTIVE_LOAN_PREDICATE_SQL_L
    ))?;

    let rows = stmt.query_map(params![limit], |row| {
        let loan_direction_raw: String = row.get(0)?;
        Ok(LoanUsageByPersonRow {
            loan_direction: LoanDirection::from_raw(Some(&loan_direction_raw))
                .as_str()
                .to_string(),
            borrower_name: row.get(1)?,
            total_consumed_g: row.get(2)?,
            completed_loans: row.get(3)?,
            active_loans: row.get(4)?,
        })
    })?;
    let mut output = Vec::new();
    for row in rows {
        output.push(row?);
    }
    Ok(output)
}

pub(crate) fn list_spool_loans_for_direction(
    conn: &Connection,
    limit: i64,
    include_returned: bool,
    direction: Option<&str>,
) -> InventoryResult<Vec<SpoolLoanDetailsRow>> {
    let mut output = Vec::new();
    visit_spool_loans_for_direction(conn, Some(limit), include_returned, direction, |row| {
        output.push(row)
    })?;
    Ok(output)
}

pub(crate) fn visit_spool_loans_for_direction(
    conn: &Connection,
    limit: Option<i64>,
    include_returned: bool,
    direction: Option<&str>,
    mut visit: impl FnMut(SpoolLoanDetailsRow),
) -> InventoryResult<()> {
    let direction_clause = match normalize_loan_direction_filter(direction).as_str() {
        "INBOUND" => format!("{LOAN_DIRECTION_SELECT_SQL_L} = 'INBOUND'"),
        "ALL" => "1 = 1".to_string(),
        _ => format!("{LOAN_DIRECTION_SELECT_SQL_L} = 'OUTBOUND'"),
    };
    let status_clause = if include_returned {
        "1 = 1".to_string()
    } else {
        format!("{ACTIVE_LOAN_PREDICATE_SQL_L} AND s.deleted_at IS NULL")
    };
    let mut stmt = conn.prepare(&format!(
        "SELECT
            l.id, l.spool_id, l.borrower_name,
            {LOAN_DIRECTION_SELECT_SQL_L} AS loan_direction,
            {LOAN_STATUS_SELECT_SQL_L} AS loan_status,
            COALESCE(NULLIF(l.counterparty_name, ''), l.borrower_name) AS counterparty_name,
            l.counterparty_contact, l.counterparty_note, l.grams_out, l.lent_note, l.lent_at,
            l.expected_return_at, l.returned_at, l.returned_grams, l.consumed_grams, l.return_note,
            s.status, s.remaining_g, s.spool_tare_weight_g,
            m.material, m.filament_name, m.color_name, m.vendor, m.hex_color
         FROM spool_loans l
         LEFT JOIN filament_spools s ON s.id = l.spool_id
         LEFT JOIN filament_master_list m ON m.id = s.master_id
         WHERE {}
           AND {}
         ORDER BY l.lent_at DESC
         LIMIT ?1",
        direction_clause, status_clause
    ))?;

    let rows = stmt.query_map(params![limit.unwrap_or(-1)], |row| {
        let spool_status_raw: Option<String> = row.get(16)?;
        Ok(SpoolLoanDetailsRow {
            loan: map_spool_loan_row_at(row, 0)?,
            spool_status: spool_status_raw
                .as_deref()
                .map(|status| normalize_spool_status(Some(status))),
            spool_remaining_g: row.get(17)?,
            spool_tare_weight_g: row.get(18)?,
            material: row.get(19)?,
            filament_name: row.get(20)?,
            color_name: row.get(21)?,
            vendor: row.get(22)?,
            hex_color: row.get(23)?,
        })
    })?;

    for row in rows {
        visit(row?);
    }
    Ok(())
}
