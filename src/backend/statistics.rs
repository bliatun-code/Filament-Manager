use std::{fmt, path::Path};

use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use time::{format_description::well_known::Rfc3339, OffsetDateTime, UtcOffset};

use super::database_low_stock_policy::load_low_stock_policy;
use super::inventory_domain::OwnershipType;
use super::low_stock_policy::LowStockPolicy;
use super::spool_defaults::{normalize_spool_status, SPOOL_OWNERSHIP_SELECT_SQL_S};
use super::statistics_value_cost::value_cost_report_from_connection;
pub use super::statistics_value_cost::{
    StatisticsCurrencyOwnershipAmount, StatisticsInventoryValueTraceRow,
    StatisticsMaterialCostTraceRow, StatisticsMonetarySummary, StatisticsValueCostCoverage,
    StatisticsValueCostMissingReasonCount, StatisticsValueCostReport,
};
use super::{database_result::InventoryResult, filament_database::FilamentDatabase};

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct InventoryOverview {
    pub total_spools: i64,
    pub total_owned_spools: i64,
    pub total_borrowed_in_spools: i64,
    /// Older Hosts and their offline snapshots omit the forecast weight.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owned_on_hand_grams: Option<i64>,
    pub in_use: i64,
    pub owned_in_use: i64,
    pub borrowed_in_in_use: i64,
    pub low_stock: i64,
    pub owned_low_stock: i64,
    pub borrowed_in_low_stock: i64,
    #[serde(default)]
    pub low_stock_policy: LowStockPolicy,
    pub total_consumption_30d: i64,
    pub owned_consumption_30d: i64,
    pub borrowed_in_consumption_30d: i64,
    #[serde(default)]
    pub consumption_12m_available: bool,
    #[serde(default)]
    pub total_consumption_12m: i64,
    #[serde(default)]
    pub consumption_12m: Vec<MonthlyConsumptionPoint>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct MonthlyConsumptionPoint {
    pub month: String,
    pub used_grams: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MaterialUsageRow {
    pub material: String,
    pub used_grams: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FilamentConsumptionRow {
    pub printer_id: Option<String>,
    pub printer_name: Option<String>,
    pub material: String,
    pub filament_name: String,
    pub color_name: String,
    pub hex_color: Option<String>,
    pub vendor: String,
    pub ownership_type: String,
    pub owner_name: Option<String>,
    pub used_grams: i64,
    pub jobs: i64,
}

/// A reporting interval expressed as a half-open UTC range: `[start_at_utc, end_at_utc)`.
/// The UI converts inclusive local calendar dates to these exact UTC boundaries before querying.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct StatisticsPeriod {
    pub start_at_utc: String,
    pub end_at_utc: String,
}

/// Omitting this option retains the complete report used by earlier Clients.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StatisticsTrace {
    Summary,
    Inventory,
    Material,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct StatisticsPeriodPrinterUsageRow {
    pub printer_id: String,
    pub total_jobs: i64,
    pub successful_jobs: i64,
    pub failed_jobs: i64,
    pub total_used_g: i64,
    pub last_job_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PrintActivity {
    pub empty_spools: i64,
    pub seconds: i64,
    pub timed: i64,
    pub longest_seconds: Option<i64>,
    pub longest_at: Option<i64>,
    // Unix seconds let the viewer assign dates in its own time zone, including DST.
    pub jobs: Vec<(i64, i64)>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StatisticsPeriodReport {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub print_activity: Option<PrintActivity>,
    pub period: StatisticsPeriod,
    pub total_used_g: i64,
    pub owned_used_g: i64,
    pub borrowed_in_used_g: i64,
    pub total_jobs: i64,
    pub successful_jobs: i64,
    pub failed_jobs: i64,
    pub printer_usage: Vec<StatisticsPeriodPrinterUsageRow>,
    pub filament_consumption: Vec<FilamentConsumptionRow>,
    /// Absent when deserializing reports from a Host predating value/cost reporting.
    #[serde(default)]
    pub value_cost: Option<StatisticsValueCostReport>,
}

#[derive(Debug)]
pub enum StatisticsPeriodError {
    InvalidPeriod(String),
    Database(rusqlite::Error),
}

impl fmt::Display for StatisticsPeriodError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidPeriod(message) => formatter.write_str(message),
            Self::Database(error) => write!(formatter, "{error}"),
        }
    }
}

impl std::error::Error for StatisticsPeriodError {}

impl From<rusqlite::Error> for StatisticsPeriodError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct ValidatedStatisticsPeriod {
    pub(super) start_unix_seconds: i64,
    pub(super) end_unix_seconds: i64,
}

fn validate_statistics_period(
    period: &StatisticsPeriod,
) -> Result<ValidatedStatisticsPeriod, StatisticsPeriodError> {
    let parse_boundary = |label: &str, value: &str| {
        let trimmed = value.trim();
        let parsed = OffsetDateTime::parse(trimmed, &Rfc3339).map_err(|_| {
            StatisticsPeriodError::InvalidPeriod(format!(
                "Statistics period {label} must be a valid RFC 3339 timestamp."
            ))
        })?;
        if parsed.offset() != UtcOffset::UTC {
            return Err(StatisticsPeriodError::InvalidPeriod(format!(
                "Statistics period {label} must use the UTC offset."
            )));
        }
        if parsed.nanosecond() != 0 {
            return Err(StatisticsPeriodError::InvalidPeriod(format!(
                "Statistics period {label} must use whole-second precision."
            )));
        }
        Ok(parsed.unix_timestamp())
    };

    let start_unix_seconds = parse_boundary("start", &period.start_at_utc)?;
    let end_unix_seconds = parse_boundary("end", &period.end_at_utc)?;
    if end_unix_seconds <= start_unix_seconds {
        return Err(StatisticsPeriodError::InvalidPeriod(
            "Statistics period end must be after start.".to_string(),
        ));
    }
    Ok(ValidatedStatisticsPeriod {
        start_unix_seconds,
        end_unix_seconds,
    })
}

// Only file-only settlements have an exact job and per-roll mass. Earlier or mixed
// settlements retain their recorded whole grams, even when part of a plate is known.
pub(super) const LIVE_JOB_MASS: &str = "live_jobs AS NOT MATERIALIZED (
    SELECT u.*, CASE WHEN u.plate_estimated_mg IS NOT NULL AND json_valid(u.plate_evidence_json)
                     THEN CASE WHEN json_extract(u.plate_evidence_json, '$.file_usage_settled') = 1
                               THEN u.plate_estimated_mg END END AS file_mg
    FROM printer_live_usage_sessions u
)";

pub(super) fn rounded_grams(milligrams: i128) -> i64 {
    let rounded = milligrams.saturating_add(500 * milligrams.signum()) / 1000;
    rounded.clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64
}

// Keep legacy INTEGER grams in their native unit: multiplying an i64 by 1000
// in SQLite can silently promote it to REAL before aggregation.
pub(super) fn mass_from_columns(row: &rusqlite::Row<'_>, column: usize) -> rusqlite::Result<i128> {
    let grams: i64 = row.get(column)?;
    let fraction_mg: i64 = row.get(column + 1)?;
    Ok(i128::from(grams) * 1000 + i128::from(fraction_mg))
}

const MASS_COLUMNS: &str =
    "CAST(COALESCE(SUM(u.used_g), 0) AS INTEGER), COALESCE(SUM(u.fraction_mg), 0)";
const MASS_ORDER: &str =
    "SUM(u.used_g) + SUM(u.fraction_mg) / 1000 DESC, SUM(u.fraction_mg) % 1000 DESC";

fn ownership_mass_columns() -> String {
    let owned = format!(
        "u.spool_id IS NOT NULL AND ({SPOOL_OWNERSHIP_SELECT_SQL_S} = 'OWNED' OR s.id IS NULL)"
    );
    let borrowed = format!("{SPOOL_OWNERSHIP_SELECT_SQL_S} = 'BORROWED_IN'");
    format!(
        "{MASS_COLUMNS},
        CAST(COALESCE(SUM(u.used_g) FILTER (WHERE {owned}), 0) AS INTEGER),
        COALESCE(SUM(u.fraction_mg) FILTER (WHERE {owned}), 0),
        CAST(COALESCE(SUM(u.used_g) FILTER (WHERE {borrowed}), 0) AS INTEGER),
        COALESCE(SUM(u.fraction_mg) FILTER (WHERE {borrowed}), 0)"
    )
}

fn usage_rows() -> String {
    format!("{LIVE_JOB_MASS},
        live_parts AS (
            SELECT u.id AS session_id, u.printer_id, us.spool_id, u.success,
                   COALESCE(u.finished_at, u.last_seen_at, u.started_at) AS used_at,
                   CASE WHEN u.file_mg IS NOT NULL THEN us.plate_added_mg END AS file_part_mg,
                   us.used_g AS recorded_g
            FROM printer_live_usage_session_spools us JOIN live_jobs u ON u.id = us.session_id
        ),
        assigned_usage AS (
            SELECT 'manual:' || p.id AS usage_job_id, p.printer_id, p.spool_id,
                   p.started_at AS used_at, p.material_used_g AS used_g, 0 AS fraction_mg, p.success
            FROM print_jobs p
            UNION ALL
            SELECT 'live:' || session_id, printer_id, spool_id, used_at,
                   COALESCE(file_part_mg / 1000, recorded_g), COALESCE(file_part_mg % 1000, 0), success
            FROM live_parts WHERE COALESCE(file_part_mg, recorded_g) > 0
        ),
        allocated AS (
            SELECT session_id, SUM(file_part_mg) AS file_mg,
                   SUM(recorded_g) FILTER (WHERE file_part_mg IS NULL) AS recorded_g
            FROM live_parts GROUP BY session_id
        ),
        unallocated AS (
            SELECT u.id, u.printer_id, u.success, COALESCE(u.finished_at, u.last_seen_at, u.started_at) AS used_at,
                   MAX(0, u.file_mg - COALESCE(a.file_mg, 0)) AS remaining_file_mg,
                   u.total_used_g, COALESCE(a.recorded_g, 0) AS allocated_g
            FROM live_jobs u LEFT JOIN allocated a ON a.session_id = u.id
            WHERE u.plate_usage_source IS NOT NULL
        ),
        usage_rows AS (
            SELECT * FROM assigned_usage
            UNION ALL
            SELECT 'live:' || id, printer_id, NULL, used_at,
                   MAX(0, COALESCE(remaining_file_mg / 1000, total_used_g) - allocated_g),
                   CASE WHEN remaining_file_mg / 1000 >= allocated_g THEN remaining_file_mg % 1000 ELSE 0 END, success
            FROM unallocated
        )")
}

fn print_activity(
    connection: &Connection,
    bounds: ValidatedStatisticsPeriod,
) -> rusqlite::Result<Option<PrintActivity>> {
    // Only year-length reports need the calendar. Keep everyday period requests small.
    let span = bounds.end_unix_seconds - bounds.start_unix_seconds;
    if !(364 * 86400..=367 * 86400).contains(&span) {
        return Ok(None);
    }
    let args = params![bounds.start_unix_seconds, bounds.end_unix_seconds];
    let empty_spools = connection.query_row(
        "SELECT COUNT(DISTINCT spool_id) FROM spool_history_events
         WHERE event_type='USED_UP' AND unixepoch(created_at) >= ?1 AND unixepoch(created_at) < ?2",
        args,
        |r| r.get(0),
    )?;
    let mut result = PrintActivity {
        empty_spools,
        seconds: 0,
        timed: 0,
        longest_seconds: None,
        longest_at: None,
        jobs: Vec::new(),
    };
    // Count executions directly. Joining spool rows would multiply multicolor jobs.
    let mut statement = connection.prepare(
        "WITH attempts AS (
           SELECT unixepoch(started_at) AS at_time, unixepoch(ended_at)-unixepoch(started_at) AS elapsed
           FROM print_jobs
           UNION ALL
           SELECT unixepoch(finished_at), unixepoch(finished_at)-unixepoch(started_at)
           FROM printer_live_usage_sessions WHERE status IN ('COMPLETED','FAILED')
         )
         SELECT at_time, COUNT(*), COUNT(*) FILTER (WHERE elapsed>0), SUM(MAX(0,coalesce(elapsed,0))), MAX(elapsed)
         FROM attempts WHERE at_time>=?1 AND at_time<?2 GROUP BY at_time ORDER BY at_time")?;
    let mut rows = statement.query(args)?;
    while let Some(row) = rows.next()? {
        let at = row.get(0)?;
        result.jobs.push((at, row.get(1)?));
        result.timed += row.get::<_, i64>(2)?;
        result.seconds += row.get::<_, i64>(3)?;
        let longest: Option<i64> = row.get(4)?;
        if longest.unwrap_or(0) > result.longest_seconds.unwrap_or(0) {
            result.longest_at = Some(at);
            result.longest_seconds = longest;
        }
    }
    Ok(Some(result))
}

pub struct StatisticsEngine {
    conn: Connection,
}

impl StatisticsEngine {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, rusqlite::Error> {
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;
        Ok(Self { conn })
    }

    pub fn inventory_overview(&self) -> Result<InventoryOverview, rusqlite::Error> {
        inventory_overview_from_connection(&self.conn)
    }

    pub fn top_materials(&self, limit: i64) -> Result<Vec<MaterialUsageRow>, rusqlite::Error> {
        let mut stmt = self.conn.prepare(&format!(
            "WITH {} SELECT m.material, {MASS_COLUMNS}
             FROM assigned_usage u
             LEFT JOIN filament_spools s ON u.spool_id = s.id
             LEFT JOIN filament_master_list m ON s.master_id = m.id
             GROUP BY m.material
             ORDER BY {MASS_ORDER}
             LIMIT ?1",
            usage_rows()
        ))?;

        let rows = stmt.query_map(params![limit], |row| {
            Ok(MaterialUsageRow {
                material: row.get(0)?,
                used_grams: rounded_grams(mass_from_columns(row, 1)?),
            })
        })?;

        let mut results = Vec::new();
        for row in rows {
            results.push(row?);
        }
        Ok(results)
    }

    pub fn filament_consumption(
        &self,
        limit: i64,
        printer_id: Option<&str>,
    ) -> Result<Vec<FilamentConsumptionRow>, rusqlite::Error> {
        Self::filament_consumption_with_bounds(&self.conn, limit, printer_id, None)
    }

    pub fn period_report(
        &self,
        period: &StatisticsPeriod,
    ) -> Result<StatisticsPeriodReport, StatisticsPeriodError> {
        self.period_report_with_trace(period, None)
    }

    pub fn period_report_with_trace(
        &self,
        period: &StatisticsPeriod,
        trace: Option<StatisticsTrace>,
    ) -> Result<StatisticsPeriodReport, StatisticsPeriodError> {
        self.period_report_with_hook(period, trace, || Ok(()))
    }

    fn period_report_with_hook(
        &self,
        period: &StatisticsPeriod,
        trace: Option<StatisticsTrace>,
        after_snapshot_started: impl FnOnce() -> Result<(), StatisticsPeriodError>,
    ) -> Result<StatisticsPeriodReport, StatisticsPeriodError> {
        let bounds = validate_statistics_period(period)?;
        let transaction = Transaction::new_unchecked(&self.conn, TransactionBehavior::Deferred)?;
        let report = Self::period_report_from_connection(
            &transaction,
            period,
            bounds,
            trace,
            after_snapshot_started,
        )?;
        transaction.commit()?;
        Ok(report)
    }

    fn period_report_from_connection(
        connection: &Connection,
        period: &StatisticsPeriod,
        bounds: ValidatedStatisticsPeriod,
        trace: Option<StatisticsTrace>,
        after_snapshot_started: impl FnOnce() -> Result<(), StatisticsPeriodError>,
    ) -> Result<StatisticsPeriodReport, StatisticsPeriodError> {
        let usage = usage_rows();
        let ownership_mass = ownership_mass_columns();
        let (
            total_used_g,
            owned_used_g,
            borrowed_in_used_g,
            total_jobs,
            successful_jobs,
            failed_jobs,
        ): (i64, i64, i64, i64, i64, i64) = connection.query_row(
            &format!(
                "WITH {usage}
                 SELECT
                    {ownership_mass},
                    COUNT(DISTINCT u.usage_job_id) AS total_jobs,
                    COUNT(DISTINCT CASE WHEN u.success = 1 THEN u.usage_job_id END)
                        AS successful_jobs,
                    COUNT(DISTINCT CASE WHEN u.success = 0 THEN u.usage_job_id END)
                        AS failed_jobs
                 FROM usage_rows u
                 LEFT JOIN filament_spools s ON s.id = u.spool_id
                 WHERE unixepoch(u.used_at) >= ?1
                   AND unixepoch(u.used_at) < ?2"
            ),
            params![bounds.start_unix_seconds, bounds.end_unix_seconds],
            |row| {
                Ok((
                    rounded_grams(mass_from_columns(row, 0)?),
                    rounded_grams(mass_from_columns(row, 2)?),
                    rounded_grams(mass_from_columns(row, 4)?),
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                ))
            },
        )?;
        after_snapshot_started()?;

        let mut printer_stmt = connection.prepare(&format!(
            "WITH {usage}
             SELECT
                pr.id,
                COUNT(DISTINCT u.usage_job_id) AS total_jobs,
                COUNT(DISTINCT CASE WHEN u.success = 1 THEN u.usage_job_id END)
                    AS successful_jobs,
                COUNT(DISTINCT CASE WHEN u.success = 0 THEN u.usage_job_id END)
                    AS failed_jobs,
                {MASS_COLUMNS},
                MAX(datetime(u.used_at)) AS last_job_at
             FROM printers pr
             LEFT JOIN usage_rows u
               ON u.printer_id = pr.id
              AND unixepoch(u.used_at) >= ?1
              AND unixepoch(u.used_at) < ?2
             GROUP BY pr.id
             ORDER BY pr.created_at ASC, pr.name ASC"
        ))?;
        let printer_usage = printer_stmt
            .query_map(
                params![bounds.start_unix_seconds, bounds.end_unix_seconds],
                |row| {
                    Ok(StatisticsPeriodPrinterUsageRow {
                        printer_id: row.get(0)?,
                        total_jobs: row.get(1)?,
                        successful_jobs: row.get(2)?,
                        failed_jobs: row.get(3)?,
                        total_used_g: rounded_grams(mass_from_columns(row, 4)?),
                        last_job_at: row.get(6)?,
                    })
                },
            )?
            .collect::<Result<Vec<_>, _>>()?;
        let filament_consumption =
            Self::filament_consumption_with_bounds(connection, 2_000, None, Some(bounds))?;
        let value_cost = Some(value_cost_report_from_connection(
            connection, bounds, trace,
        )?);

        Ok(StatisticsPeriodReport {
            print_activity: print_activity(connection, bounds)?,
            period: StatisticsPeriod {
                start_at_utc: period.start_at_utc.trim().to_string(),
                end_at_utc: period.end_at_utc.trim().to_string(),
            },
            total_used_g,
            owned_used_g,
            borrowed_in_used_g,
            total_jobs,
            successful_jobs,
            failed_jobs,
            printer_usage,
            filament_consumption,
            value_cost,
        })
    }

    fn filament_consumption_with_bounds(
        connection: &Connection,
        limit: i64,
        printer_id: Option<&str>,
        period: Option<ValidatedStatisticsPeriod>,
    ) -> Result<Vec<FilamentConsumptionRow>, rusqlite::Error> {
        let usage = usage_rows();
        let mut stmt = connection.prepare(&format!(
            "WITH {usage}
             SELECT
                u.printer_id,
                pr.name AS printer_name,
                COALESCE(NULLIF(m.material, ''), 'Unknown') AS material,
                COALESCE(NULLIF(m.filament_name, ''), 'Unknown') AS filament_name,
                COALESCE(NULLIF(m.color_name, ''), 'Unknown') AS color_name,
                m.hex_color,
                COALESCE(NULLIF(m.vendor, ''), 'Unknown') AS vendor,
                {SPOOL_OWNERSHIP_SELECT_SQL_S} AS ownership_type,
                NULLIF(CASE
                    WHEN {SPOOL_OWNERSHIP_SELECT_SQL_S} = 'BORROWED_IN'
                    THEN COALESCE(NULLIF(s.owner_name, ''), '')
                    ELSE ''
                END, '') AS owner_name,
                {MASS_COLUMNS},
                COUNT(DISTINCT u.usage_job_id) AS jobs
             FROM assigned_usage u
             LEFT JOIN printers pr ON pr.id = u.printer_id
             LEFT JOIN filament_spools s ON u.spool_id = s.id
             LEFT JOIN filament_master_list m ON s.master_id = m.id
             WHERE (?1 IS NULL OR u.printer_id = ?1)
               AND (?2 IS NULL OR unixepoch(u.used_at) >= ?2)
               AND (?3 IS NULL OR unixepoch(u.used_at) < ?3)
             GROUP BY
               u.printer_id,
               pr.name,
               m.material,
               m.filament_name,
               m.color_name,
               m.hex_color,
               m.vendor,
               {SPOOL_OWNERSHIP_SELECT_SQL_S},
               CASE
                   WHEN {SPOOL_OWNERSHIP_SELECT_SQL_S} = 'BORROWED_IN'
                   THEN COALESCE(NULLIF(s.owner_name, ''), '')
                   ELSE ''
               END
             HAVING SUM(u.used_g) + SUM(u.fraction_mg) / 1000 > 0
                 OR (SUM(u.used_g) + SUM(u.fraction_mg) / 1000 = 0 AND SUM(u.fraction_mg) % 1000 > 0)
             ORDER BY {MASS_ORDER}
             LIMIT ?4",
        ))?;

        let rows = stmt.query_map(
            params![
                printer_id,
                period.map(|value| value.start_unix_seconds),
                period.map(|value| value.end_unix_seconds),
                limit
            ],
            |row| {
                Ok(FilamentConsumptionRow {
                    printer_id: row.get(0)?,
                    printer_name: row.get(1)?,
                    material: row.get(2)?,
                    filament_name: row.get(3)?,
                    color_name: row.get(4)?,
                    hex_color: row.get(5)?,
                    vendor: row.get(6)?,
                    ownership_type: row.get(7)?,
                    owner_name: row.get(8)?,
                    used_grams: rounded_grams(mass_from_columns(row, 9)?),
                    jobs: row.get(11)?,
                })
            },
        )?;

        let mut results = Vec::new();
        for row in rows {
            results.push(row?);
        }
        Ok(results)
    }
}

impl FilamentDatabase {
    pub fn inventory_overview(&self) -> InventoryResult<InventoryOverview> {
        inventory_overview_from_connection(self.connection()).map_err(Into::into)
    }
}

fn inventory_overview_from_connection(
    connection: &Connection,
) -> Result<InventoryOverview, rusqlite::Error> {
    let stock = inventory_stock_from_connection(connection)?;
    let usage = usage_rows();
    let ownership_mass = ownership_mass_columns();
    let (total_consumption_30d, owned_consumption_30d, borrowed_in_consumption_30d): (
        i64,
        i64,
        i64,
    ) = connection.query_row(
        &format!(
            "WITH {usage}
             SELECT
                {ownership_mass}
             FROM usage_rows u
             LEFT JOIN filament_spools s ON s.id = u.spool_id
             WHERE datetime(u.used_at) >= datetime('now', '-30 days')"
        ),
        [],
        |row| {
            Ok((
                rounded_grams(mass_from_columns(row, 0)?),
                rounded_grams(mass_from_columns(row, 2)?),
                rounded_grams(mass_from_columns(row, 4)?),
            ))
        },
    )?;
    let (consumption_12m, total_consumption_12m) =
        monthly_consumption_12m_from_connection(connection)?;

    Ok(InventoryOverview {
        total_consumption_30d,
        owned_consumption_30d,
        borrowed_in_consumption_30d,
        consumption_12m_available: true,
        total_consumption_12m,
        consumption_12m,
        ..stock
    })
}

fn inventory_stock_from_connection(connection: &Connection) -> rusqlite::Result<InventoryOverview> {
    let mut overview = InventoryOverview {
        low_stock_policy: load_low_stock_policy(connection)?,
        ..Default::default()
    };
    let mut statement = connection.prepare(
        "SELECT COALESCE(s.remaining_g, s.current_weight_g, NULLIF(s.initial_weight_g, 0)),
                s.status, s.ownership_type, m.material
         FROM filament_spools s
         JOIN filament_master_list m ON m.id = s.master_id
         WHERE s.deleted_at IS NULL",
    )?;
    let mut rows = statement.query([])?;
    let mut owned_grams = 0_i64;
    while let Some(row) = rows.next()? {
        overview.total_spools += 1;
        // Use the same status aliases and ownership rules as the full spool list.
        let status = normalize_spool_status(row.get::<_, Option<String>>(1)?.as_deref());
        if status != "IN_STOCK" && status != "ASSIGNED" {
            continue;
        }
        let borrowed =
            OwnershipType::from_raw(row.get::<_, Option<String>>(2)?.as_deref()).is_borrowed_in();
        let grams: Option<i64> = row.get(0)?;
        let assigned = status == "ASSIGNED";
        let material: String = row.get(3)?;
        let threshold = overview.low_stock_policy.threshold_for_material(&material);
        let low = grams.is_some_and(|grams| (0..=threshold).contains(&grams));
        overview.in_use += i64::from(assigned);
        overview.low_stock += i64::from(low);
        if borrowed {
            overview.total_borrowed_in_spools += 1;
            overview.borrowed_in_in_use += i64::from(assigned);
            overview.borrowed_in_low_stock += i64::from(low);
        } else {
            overview.total_owned_spools += 1;
            overview.owned_in_use += i64::from(assigned);
            overview.owned_low_stock += i64::from(low);
            owned_grams = owned_grams.saturating_add(grams.unwrap_or_default().max(0));
        }
    }
    overview.owned_on_hand_grams = Some(owned_grams);
    Ok(overview)
}

fn monthly_consumption_12m_from_connection(
    connection: &Connection,
) -> Result<(Vec<MonthlyConsumptionPoint>, i64), rusqlite::Error> {
    let usage = usage_rows();
    let mut stmt = connection.prepare(&format!(
        "WITH RECURSIVE months(month_start, month) AS (
            SELECT date('now', 'localtime', 'start of month', '-11 months'),
                   strftime('%Y-%m', date('now', 'localtime', 'start of month', '-11 months'))
            UNION ALL
            SELECT date(month_start, '+1 month'),
                   strftime('%Y-%m', date(month_start, '+1 month'))
            FROM months
            WHERE month_start < date('now', 'localtime', 'start of month')
         ),
         {usage},
         monthly_usage AS (
            SELECT strftime('%Y-%m', datetime(used_at, 'localtime')) AS month,
                   CAST(COALESCE(SUM(used_g), 0) AS INTEGER) AS used_g, SUM(fraction_mg) AS fraction_mg
            FROM usage_rows
            WHERE datetime(used_at, 'localtime') >=
                      datetime('now', 'localtime', 'start of month', '-11 months')
              AND datetime(used_at, 'localtime') <
                      datetime('now', 'localtime', 'start of month', '+1 month')
            GROUP BY strftime('%Y-%m', datetime(used_at, 'localtime'))
         )
         SELECT months.month, COALESCE(monthly_usage.used_g, 0), COALESCE(monthly_usage.fraction_mg, 0)
         FROM months
         LEFT JOIN monthly_usage ON monthly_usage.month = months.month
         ORDER BY months.month_start ASC"
    ))?;

    let mut whole_year_mg = 0;
    let months = stmt
        .query_map([], |row| {
            let mg = mass_from_columns(row, 1)?;
            whole_year_mg += mg;
            Ok(MonthlyConsumptionPoint {
                month: row.get(0)?,
                used_grams: rounded_grams(mg),
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok((months, rounded_grams(whole_year_mg)))
}

#[cfg(test)]
mod tests {
    use super::{
        InventoryOverview, StatisticsEngine, StatisticsPeriod, StatisticsPeriodError,
        StatisticsPeriodReport,
    };
    use crate::backend::database_printer_usage_sessions::{
        LiveUsageDeltaInput, LiveUsageSessionInput,
    };
    use crate::backend::filament_database::{
        FilamentDatabase, LowStockMaterialOverride, LowStockPolicy, ManualMasterInput, SpoolRow,
    };
    use crate::backend::inventory_domain::LOW_STOCK_THRESHOLD_G;
    use rusqlite::params;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_db_path(test_name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!("filament-manager-stats-{test_name}-{nanos}.db"))
    }

    #[test]
    fn inventory_overview_deserializes_legacy_payload_without_12_month_fields() {
        let overview: InventoryOverview = serde_json::from_value(serde_json::json!({
            "total_spools": 3,
            "total_owned_spools": 2,
            "total_borrowed_in_spools": 1,
            "in_use": 1,
            "owned_in_use": 1,
            "borrowed_in_in_use": 0,
            "low_stock": 1,
            "owned_low_stock": 1,
            "borrowed_in_low_stock": 0,
            "total_consumption_30d": 75,
            "owned_consumption_30d": 75,
            "borrowed_in_consumption_30d": 0
        }))
        .expect("legacy inventory overview should deserialize");

        assert_eq!(overview.owned_on_hand_grams, None);
        assert_eq!(overview.total_consumption_12m, 0);
        assert!(overview.consumption_12m.is_empty());
        assert!(!overview.consumption_12m_available);
        assert_eq!(overview.low_stock_policy.default_threshold_g, 200);
        assert!(overview.low_stock_policy.material_overrides.is_empty());
    }

    #[test]
    fn print_year_counts_jobs_and_distinct_empty_rolls_in_half_open_period() {
        let db = FilamentDatabase::open(std::path::Path::new(":memory:")).unwrap();
        db.apply_schema().unwrap();
        db.upsert_printer_with_ams("p", "P1S", "Test", 1, 4)
            .unwrap();
        let conn = db.connection();
        conn.execute_batch("INSERT INTO printer_live_usage_sessions
          (id, printer_id, session_key, started_at, last_seen_at, finished_at, status, success) VALUES
          ('x','p','1','2025-12-31 23:45:00','','2026-01-01','COMPLETED',1),
          ('y','p','2','2026-01-01','','2026-01-01 00:02:00','FAILED',0),
          ('z','p','3','2026-01-01','',NULL,'ACTIVE',NULL);
          INSERT INTO print_jobs(id,started_at,ended_at) VALUES
          ('a','2026-01-01','2026-01-01 00:05:00'), ('b','2026-01-01',NULL), ('c','2027-01-01',NULL);
          INSERT INTO filament_master_list(id,material,filament_name,color_name,vendor) VALUES ('pla','PLA','Basic','Red','Test');
          INSERT INTO filament_spools(id,master_id,status) VALUES ('s','pla','EMPTY');
          INSERT INTO spool_history_events(id,spool_id,event_type,created_at,payload_json) VALUES
          ('a','s','USED_UP','2026-02-01','{}'), ('b','s','USED_UP','2026-04-01','{}');").unwrap();
        let bounds = super::validate_statistics_period(&StatisticsPeriod {
            start_at_utc: "2026-01-01T00:00:00Z".into(),
            end_at_utc: "2027-01-01T00:00:00Z".into(),
        })
        .unwrap();
        let activity = super::print_activity(conn, bounds).unwrap().unwrap();
        assert_eq!(
            activity.jobs,
            vec![
                (bounds.start_unix_seconds, 3),
                (bounds.start_unix_seconds + 120, 1)
            ]
        );
        assert_eq!(
            (activity.empty_spools, activity.timed, activity.seconds),
            (1, 3, 1320)
        );
        assert_eq!(activity.longest_seconds, Some(900));
        assert_eq!(activity.longest_at, Some(bounds.start_unix_seconds));
    }

    #[test]
    fn period_report_deserializes_legacy_payload_without_value_cost() {
        let report: StatisticsPeriodReport = serde_json::from_value(serde_json::json!({
            "period": {
                "start_at_utc": "2026-08-01T00:00:00Z",
                "end_at_utc": "2026-08-02T00:00:00Z"
            },
            "total_used_g": 0,
            "owned_used_g": 0,
            "borrowed_in_used_g": 0,
            "total_jobs": 0,
            "successful_jobs": 0,
            "failed_jobs": 0,
            "printer_usage": [],
            "filament_consumption": []
        }))
        .expect("legacy period report should deserialize");

        assert_eq!(report.value_cost, None);
    }

    #[test]
    fn period_report_reads_all_breakdowns_from_one_deferred_snapshot() {
        let db_path = temp_db_path("period-coherent-snapshot");
        let result = (|| -> Result<(), String> {
            let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
            db.apply_schema().map_err(|error| error.to_string())?;
            db.connection()
                .execute_batch("PRAGMA journal_mode = WAL;")
                .map_err(|error| error.to_string())?;
            let master_id = db
                .upsert_manual_master(ManualMasterInput {
                    material: "PLA",
                    filament_name: "Basic",
                    color_name: "Black",
                    hex_color: Some("#000000"),
                    product_url: None,
                    vendor: Some("Generic"),
                    default_weight: Some(1000),
                })
                .map_err(|error| error.to_string())?;
            db.connection()
                .execute(
                    "INSERT INTO filament_spools (
                        id, master_id, status, ownership_type, initial_weight_g, remaining_g,
                        purchase_price, purchase_currency
                     ) VALUES ('snapshot-spool', ?1, 'IN_STOCK', 'OWNED', 1000, 1000, 100, 'NOK')",
                    params![master_id],
                )
                .map_err(|error| error.to_string())?;
            drop(db);

            let writer = rusqlite::Connection::open(&db_path).map_err(|error| error.to_string())?;
            writer
                .busy_timeout(std::time::Duration::from_secs(5))
                .map_err(|error| error.to_string())?;
            let stats = StatisticsEngine::open(&db_path).map_err(|error| error.to_string())?;
            let period = StatisticsPeriod {
                start_at_utc: "2026-08-01T00:00:00Z".to_string(),
                end_at_utc: "2026-08-02T00:00:00Z".to_string(),
            };
            let report = stats
                .period_report_with_hook(&period, None, || {
                    writer.execute(
                        "UPDATE filament_spools SET purchase_price = 200 WHERE id = 'snapshot-spool'",
                        [],
                    )?;
                    Ok(())
                })
                .map_err(|error| error.to_string())?;

            let snapshot_amount = report
                .value_cost
                .as_ref()
                .and_then(|value_cost| value_cost.inventory_value.totals.first())
                .map(|total| total.amount)
                .ok_or_else(|| "missing snapshot inventory total".to_string())?;
            assert_eq!(snapshot_amount, 100.0);

            let fresh_report = stats
                .period_report(&period)
                .map_err(|error| error.to_string())?;
            let fresh_amount = fresh_report
                .value_cost
                .as_ref()
                .and_then(|value_cost| value_cost.inventory_value.totals.first())
                .map(|total| total.amount)
                .ok_or_else(|| "missing fresh inventory total".to_string())?;
            assert_eq!(fresh_amount, 200.0);
            Ok(())
        })();

        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!("period report coherent snapshot test failed: {message}");
        }
    }

    #[test]
    fn inventory_overview_splits_owned_and_borrowed_in_metrics() {
        let db_path = temp_db_path("ownership-split");

        let result = (|| -> Result<(), String> {
            let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
            db.apply_schema().map_err(|error| error.to_string())?;

            let master_id = db
                .upsert_manual_master(ManualMasterInput {
                    material: "PLA",
                    filament_name: "Basic",
                    color_name: "Red",
                    hex_color: Some("#ff5544"),
                    product_url: None,
                    vendor: Some("Generic"),
                    default_weight: Some(1000),
                })
                .map_err(|error| error.to_string())?;

            db.insert_spool(&SpoolRow {
                id: "owned_1".to_string(),
                master_id: master_id.clone(),
                qr_code: None,
                rfid_tag: None,
                rfid_observed_at: None,
                status: "IN_STOCK".to_string(),
                ownership_type: "OWNED".to_string(),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                current_weight_g: Some(650),
                remaining_g: Some(650),
                spool_tare_weight_g: None,
                location_id: None,
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                last_used_at: None,

                purchase_currency: None,

                supplier_reference: None,
                purchase_price_batch_locked: false,
                purchase_price_source: None,
            })
            .map_err(|error| error.to_string())?;

            db.insert_spool(&SpoolRow {
                id: "owned_2".to_string(),
                master_id: master_id.clone(),
                qr_code: None,
                rfid_tag: None,
                rfid_observed_at: None,
                status: "in-use".to_string(),
                ownership_type: "OWNED".to_string(),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                current_weight_g: Some(180),
                remaining_g: Some(180),
                spool_tare_weight_g: None,
                location_id: None,
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                last_used_at: None,

                purchase_currency: None,

                supplier_reference: None,
                purchase_price_batch_locked: false,
                purchase_price_source: None,
            })
            .map_err(|error| error.to_string())?;

            db.insert_spool(&SpoolRow {
                id: "borrowed_1".to_string(),
                master_id: master_id.clone(),
                qr_code: None,
                rfid_tag: None,
                rfid_observed_at: None,
                status: "assigned".to_string(),
                ownership_type: "borrowed-in".to_string(),
                owner_name: Some("Alice".to_string()),
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(900),
                current_weight_g: Some(140),
                remaining_g: Some(140),
                spool_tare_weight_g: None,
                location_id: None,
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                last_used_at: None,

                purchase_currency: None,

                supplier_reference: None,
                purchase_price_batch_locked: false,
                purchase_price_source: None,
            })
            .map_err(|error| error.to_string())?;

            db.insert_spool(&SpoolRow {
                id: "empty_1".to_string(),
                master_id: master_id.clone(),
                qr_code: None,
                rfid_tag: None,
                rfid_observed_at: None,
                status: "EMPTY".to_string(),
                ownership_type: "OWNED".to_string(),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                current_weight_g: Some(0),
                remaining_g: Some(0),
                spool_tare_weight_g: None,
                location_id: None,
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                last_used_at: None,

                purchase_currency: None,

                supplier_reference: None,
                purchase_price_batch_locked: false,
                purchase_price_source: None,
            })
            .map_err(|error| error.to_string())?;

            db.insert_spool(&SpoolRow {
                id: "lost_1".to_string(),
                master_id: master_id.clone(),
                qr_code: None,
                rfid_tag: None,
                rfid_observed_at: None,
                status: "LOST".to_string(),
                ownership_type: "OWNED".to_string(),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                current_weight_g: Some(120),
                remaining_g: Some(120),
                spool_tare_weight_g: None,
                location_id: None,
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                last_used_at: None,

                purchase_currency: None,

                supplier_reference: None,
                purchase_price_batch_locked: false,
                purchase_price_source: None,
            })
            .map_err(|error| error.to_string())?;

            db.insert_spool(&SpoolRow {
                id: "loaned_out_1".to_string(),
                master_id: master_id.clone(),
                qr_code: None,
                rfid_tag: None,
                rfid_observed_at: None,
                status: "BORROWED".to_string(),
                ownership_type: "OWNED".to_string(),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                current_weight_g: Some(190),
                remaining_g: Some(190),
                spool_tare_weight_g: None,
                location_id: None,
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                last_used_at: None,

                purchase_currency: None,

                supplier_reference: None,
                purchase_price_batch_locked: false,
                purchase_price_source: None,
            })
            .map_err(|error| error.to_string())?;

            db.upsert_printer_with_ams("printer_1", "P1S", "P1S", 1, 4)
                .map_err(|error| error.to_string())?;
            db.insert_print_job("printer_1", "owned_2", Some("Owned job"), 125, true)
                .map_err(|error| error.to_string())?;
            db.insert_print_job("printer_1", "borrowed_1", Some("Borrowed job"), 55, true)
                .map_err(|error| error.to_string())?;

            let stats = StatisticsEngine::open(&db_path).map_err(|error| error.to_string())?;
            let overview = stats
                .inventory_overview()
                .map_err(|error| error.to_string())?;

            assert_eq!(overview.owned_on_hand_grams, Some(650 + 180));
            assert_eq!(overview.total_spools, 6);
            assert_eq!(overview.total_owned_spools, 2);
            assert_eq!(overview.total_borrowed_in_spools, 1);
            assert_eq!(overview.in_use, 2);
            assert_eq!(overview.owned_in_use, 1);
            assert_eq!(overview.borrowed_in_in_use, 1);
            assert_eq!(overview.low_stock, 2);
            assert_eq!(overview.owned_low_stock, 1);
            assert_eq!(overview.borrowed_in_low_stock, 1);
            assert_eq!(overview.total_consumption_30d, 180);
            assert_eq!(overview.owned_consumption_30d, 125);
            assert_eq!(overview.borrowed_in_consumption_30d, 55);

            // A missing measurement falls back to current, then initial weight. A
            // recorded zero takes precedence, and a deleted roll leaves the stock.
            db.connection().execute_batch(
                "UPDATE filament_spools SET remaining_g = NULL WHERE id IN ('owned_1', 'owned_2');
                 UPDATE filament_spools SET current_weight_g = NULL WHERE id = 'owned_2';",
            ).unwrap();
            let stock = stats.inventory_overview().unwrap();
            assert_eq!(stock.owned_on_hand_grams, Some(650 + 1000));
            db.connection()
                .execute_batch(
                    "UPDATE filament_spools SET remaining_g = 0 WHERE id = 'owned_1';
                 UPDATE filament_spools SET deleted_at = CURRENT_TIMESTAMP WHERE id = 'owned_2';",
                )
                .unwrap();
            let stock = stats.inventory_overview().unwrap();
            assert_eq!(stock.total_owned_spools, 1);
            assert_eq!(stock.owned_on_hand_grams, Some(0));

            Ok(())
        })();

        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!(
                "inventory_overview_splits_owned_and_borrowed_in_metrics test failed: {message}"
            );
        }
    }

    #[test]
    fn inventory_overview_applies_low_stock_boundaries_without_truncating_count() {
        let db_path = temp_db_path("low-stock-boundaries");

        let result = (|| -> Result<(), String> {
            let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
            db.apply_schema().map_err(|error| error.to_string())?;

            let master_id = db
                .upsert_manual_master(ManualMasterInput {
                    material: "PLA",
                    filament_name: "Basic",
                    color_name: "Black",
                    hex_color: Some("#000000"),
                    product_url: None,
                    vendor: Some("Generic"),
                    default_weight: Some(1000),
                })
                .map_err(|error| error.to_string())?;

            db.connection()
                .execute(
                    "INSERT INTO filament_spools (
                        id, master_id, status, ownership_type,
                        initial_weight_g, current_weight_g, remaining_g
                     ) VALUES ('boundary_spool', ?1, 'IN_STOCK', 'OWNED', 1000, 0, 0)",
                    params![&master_id],
                )
                .map_err(|error| error.to_string())?;

            assert_eq!(LOW_STOCK_THRESHOLD_G, 200);
            for (remaining_g, current_g, initial_g, expected_low_stock) in [
                (Some(-1), Some(50), 1000, 0),
                (Some(0), Some(50), 1000, 1),
                (Some(1), Some(500), 1000, 1),
                (Some(199), Some(199), 1000, 1),
                (Some(200), Some(200), 1000, 1),
                (None, Some(150), 1000, 1),
                (None, Some(0), 100, 1),
                (None, None, 0, 0),
                (None, None, 100, 1),
                (Some(201), Some(201), 1000, 0),
            ] {
                db.connection()
                    .execute(
                        "UPDATE filament_spools
                         SET remaining_g = ?1, current_weight_g = ?2, initial_weight_g = ?3
                         WHERE id = 'boundary_spool'",
                        params![remaining_g, current_g, initial_g],
                    )
                    .map_err(|error| error.to_string())?;

                let overview = db.inventory_overview().map_err(|error| error.to_string())?;
                assert_eq!(
                    overview.low_stock, expected_low_stock,
                    "unexpected low-stock count for weights {remaining_g:?}, {current_g:?}, {initial_g}"
                );
            }

            for index in 0..6 {
                db.connection()
                    .execute(
                        "INSERT INTO filament_spools (
                            id, master_id, status, ownership_type,
                            initial_weight_g, current_weight_g, remaining_g
                         ) VALUES (?1, ?2, 'IN_STOCK', 'OWNED', 1000, 100, 100)",
                        params![format!("low_stock_{index}"), &master_id],
                    )
                    .map_err(|error| error.to_string())?;
            }
            db.connection()
                .execute(
                    "INSERT INTO filament_spools (id, master_id, status, remaining_g)
                     VALUES ('archived_roll', ?1, 'ARCHIVED', 0),
                            ('empty_roll', ?1, 'EMPTY', 0),
                            ('unknown_weight', ?1, 'IN_STOCK', NULL)",
                    params![&master_id],
                )
                .map_err(|error| error.to_string())?;

            let overview = db.inventory_overview().map_err(|error| error.to_string())?;
            assert_eq!(overview.low_stock, 6);
            assert_eq!(overview.owned_low_stock, 6);
            assert_eq!(overview.borrowed_in_low_stock, 0);

            Ok(())
        })();

        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!(
                "inventory_overview_applies_low_stock_boundaries_without_truncating_count failed: {message}"
            );
        }
    }

    #[test]
    fn inventory_overview_and_spool_rows_share_material_thresholds_and_reset_to_default() {
        let db_path = temp_db_path("material-low-stock-thresholds");

        let result = (|| -> Result<(), String> {
            let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
            db.apply_schema().map_err(|error| error.to_string())?;
            let pla_master_id = db
                .upsert_manual_master(ManualMasterInput {
                    material: "PLA",
                    filament_name: "Basic",
                    color_name: "Black",
                    hex_color: None,
                    product_url: None,
                    vendor: Some("Generic"),
                    default_weight: Some(1000),
                })
                .map_err(|error| error.to_string())?;
            let petg_master_id = db
                .upsert_manual_master(ManualMasterInput {
                    material: "PETG",
                    filament_name: "Basic",
                    color_name: "Clear",
                    hex_color: None,
                    product_url: None,
                    vendor: Some("Generic"),
                    default_weight: Some(1000),
                })
                .map_err(|error| error.to_string())?;

            let mut settings = db
                .get_library_sync_settings()
                .map_err(|error| error.to_string())?;
            settings.low_stock_policy = LowStockPolicy {
                default_threshold_g: 250,
                material_overrides: vec![LowStockMaterialOverride {
                    material_key: "ignored".to_string(),
                    material: "  pLa  ".to_string(),
                    threshold_g: 300,
                }],
            };
            db.save_library_sync_settings(&settings)
                .map_err(|error| error.to_string())?;

            for (id, master_id, ownership, remaining_g) in [
                ("pla_below", &pla_master_id, "OWNED", 299),
                ("pla_boundary", &pla_master_id, "BORROWED_IN", 300),
                ("pla_above", &pla_master_id, "OWNED", 301),
                ("petg_below", &petg_master_id, "OWNED", 249),
                ("petg_boundary", &petg_master_id, "BORROWED_IN", 250),
                ("petg_above", &petg_master_id, "BORROWED_IN", 251),
            ] {
                db.connection()
                    .execute(
                        "INSERT INTO filament_spools (
                            id, master_id, status, ownership_type,
                            initial_weight_g, current_weight_g, remaining_g
                         ) VALUES (?1, ?2, 'IN_STOCK', ?3, 1000, ?4, ?4)",
                        params![id, master_id, ownership, remaining_g],
                    )
                    .map_err(|error| error.to_string())?;
            }

            let overview = db.inventory_overview().map_err(|error| error.to_string())?;
            assert_eq!(overview.low_stock, 4);
            assert_eq!(overview.owned_low_stock, 2);
            assert_eq!(overview.borrowed_in_low_stock, 2);
            assert_eq!(overview.low_stock_policy.default_threshold_g, 250);
            assert_eq!(
                overview.low_stock_policy.material_overrides[0].material,
                "pLa"
            );
            assert_eq!(
                overview.low_stock_policy.material_overrides[0].material_key,
                "PLA"
            );

            let rows = db
                .list_all_spools_with_master()
                .map_err(|error| error.to_string())?;
            for row in &rows {
                let expected = if row.master.material.eq_ignore_ascii_case("PLA") {
                    300
                } else {
                    250
                };
                assert_eq!(
                    row.low_stock_threshold_g,
                    Some(expected),
                    "{}",
                    row.spool.id
                );
            }

            let mut reset_settings = db
                .get_library_sync_settings()
                .map_err(|error| error.to_string())?;
            reset_settings.low_stock_policy.material_overrides.clear();
            db.save_library_sync_settings(&reset_settings)
                .map_err(|error| error.to_string())?;
            let reset_overview = db.inventory_overview().map_err(|error| error.to_string())?;
            assert_eq!(reset_overview.low_stock, 2);
            assert_eq!(reset_overview.owned_low_stock, 1);
            assert_eq!(reset_overview.borrowed_in_low_stock, 1);
            assert!(reset_overview
                .low_stock_policy
                .material_overrides
                .is_empty());
            assert!(db
                .list_all_spools_with_master()
                .map_err(|error| error.to_string())?
                .iter()
                .all(|row| row.low_stock_threshold_g == Some(250)));

            Ok(())
        })();

        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!(
                "inventory_overview_and_spool_rows_share_material_thresholds_and_reset_to_default failed: {message}"
            );
        }
    }

    #[test]
    fn inventory_overview_builds_chronological_12_month_consumption_with_zero_months() {
        let db_path = temp_db_path("12-month-consumption");

        let result = (|| -> Result<(), String> {
            let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
            db.apply_schema().map_err(|error| error.to_string())?;

            let master_id = db
                .upsert_manual_master(ManualMasterInput {
                    material: "PLA",
                    filament_name: "Basic",
                    color_name: "Red",
                    hex_color: Some("#ff5544"),
                    product_url: None,
                    vendor: Some("Generic"),
                    default_weight: Some(1000),
                })
                .map_err(|error| error.to_string())?;

            db.insert_spool(&SpoolRow {
                id: "owned_1".to_string(),
                master_id,
                qr_code: None,
                rfid_tag: None,
                rfid_observed_at: None,
                status: "IN_USE".to_string(),
                ownership_type: "OWNED".to_string(),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                current_weight_g: Some(650),
                remaining_g: Some(650),
                spool_tare_weight_g: None,
                location_id: None,
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                last_used_at: None,

                purchase_currency: None,

                supplier_reference: None,
                purchase_price_batch_locked: false,
                purchase_price_source: None,
            })
            .map_err(|error| error.to_string())?;

            db.upsert_printer_with_ams("printer_1", "P1S", "P1S", 1, 4)
                .map_err(|error| error.to_string())?;

            db.insert_print_job("printer_1", "owned_1", Some("Current month"), 25, true)
                .map_err(|error| error.to_string())?;
            db.insert_print_job(
                "printer_1",
                "owned_1",
                Some("First included month"),
                100,
                true,
            )
            .map_err(|error| error.to_string())?;
            db.insert_print_job("printer_1", "owned_1", Some("Outside window"), 999, true)
                .map_err(|error| error.to_string())?;
            db.connection()
                .execute_batch(
                    "UPDATE print_jobs
                     SET started_at = datetime('now', 'localtime', 'start of month',
                                               '+12 hours', 'utc')
                     WHERE job_name = 'Current month';
                     UPDATE print_jobs
                     SET started_at = datetime('now', 'localtime', 'start of month',
                                               '-11 months', '+12 hours', 'utc')
                     WHERE job_name = 'First included month';
                     UPDATE print_jobs
                     SET started_at = datetime('now', 'localtime', 'start of month',
                                               '-12 months', '+12 hours', 'utc')
                     WHERE job_name = 'Outside window';",
                )
                .map_err(|error| error.to_string())?;

            db.record_live_usage_delta(LiveUsageDeltaInput {
                printer_id: "printer_1",
                session_key: "subtask:middle-month",
                job_name: Some("Middle live job"),
                print_type: Some("cloud"),
                spool_id: "owned_1",
                used_grams: 40,
                observed_at: Some("2026-05-17T20:30:00Z"),
                defer_initial_delta: false,
            })
            .map_err(|error| error.to_string())?;
            db.connection()
                .execute(
                    "UPDATE printer_live_usage_sessions
                     SET finished_at = strftime(
                                                '%Y-%m-%dT%H:%M:%SZ',
                                                datetime('now', 'localtime', 'start of month',
                                                         '-5 months', '+12 hours', 'utc')),
                         last_seen_at = datetime('now'),
                         status = 'COMPLETED',
                         success = 1
                     WHERE session_key = 'subtask:middle-month'",
                    [],
                )
                .map_err(|error| error.to_string())?;

            let expected_first_month: String = db
                .connection()
                .query_row(
                    "SELECT strftime('%Y-%m', date('now', 'localtime', 'start of month', '-11 months'))",
                    [],
                    |row| row.get(0),
                )
                .map_err(|error| error.to_string())?;
            let expected_middle_month: String = db
                .connection()
                .query_row(
                    "SELECT strftime('%Y-%m', date('now', 'localtime', 'start of month', '-5 months'))",
                    [],
                    |row| row.get(0),
                )
                .map_err(|error| error.to_string())?;
            let expected_current_month: String = db
                .connection()
                .query_row(
                    "SELECT strftime('%Y-%m', date('now', 'localtime', 'start of month'))",
                    [],
                    |row| row.get(0),
                )
                .map_err(|error| error.to_string())?;

            let overview = db.inventory_overview().map_err(|error| error.to_string())?;

            assert_eq!(overview.consumption_12m.len(), 12);
            assert!(overview.consumption_12m_available);
            assert_eq!(overview.total_consumption_12m, 165);
            assert_eq!(overview.consumption_12m[0].month, expected_first_month);
            assert_eq!(overview.consumption_12m[0].used_grams, 100);
            assert_eq!(overview.consumption_12m[6].month, expected_middle_month);
            assert_eq!(overview.consumption_12m[6].used_grams, 40);
            assert_eq!(overview.consumption_12m[11].month, expected_current_month);
            assert_eq!(overview.consumption_12m[11].used_grams, 25);
            assert_eq!(
                overview
                    .consumption_12m
                    .iter()
                    .filter(|point| point.used_grams == 0)
                    .count(),
                9
            );

            Ok(())
        })();

        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!(
                "inventory_overview_builds_chronological_12_month_consumption_with_zero_months failed: {message}"
            );
        }
    }

    #[test]
    fn inventory_overview_normalizes_live_usage_timestamps_for_30_day_cutoff() {
        let db_path = temp_db_path("live-usage-cutoff-normalized");

        let result = (|| -> Result<(), String> {
            let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
            db.apply_schema().map_err(|error| error.to_string())?;

            let master_id = db
                .upsert_manual_master(ManualMasterInput {
                    material: "PLA",
                    filament_name: "Basic",
                    color_name: "Red",
                    hex_color: Some("#ff5544"),
                    product_url: None,
                    vendor: Some("Generic"),
                    default_weight: Some(1000),
                })
                .map_err(|error| error.to_string())?;

            db.insert_spool(&SpoolRow {
                id: "owned_1".to_string(),
                master_id,
                qr_code: None,
                rfid_tag: None,
                rfid_observed_at: None,
                status: "IN_USE".to_string(),
                ownership_type: "OWNED".to_string(),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                current_weight_g: Some(650),
                remaining_g: Some(650),
                spool_tare_weight_g: None,
                location_id: None,
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                last_used_at: None,

                purchase_currency: None,

                supplier_reference: None,
                purchase_price_batch_locked: false,
                purchase_price_source: None,
            })
            .map_err(|error| error.to_string())?;

            db.upsert_printer_with_ams("printer_1", "P1S", "P1S", 1, 4)
                .map_err(|error| error.to_string())?;

            db.record_live_usage_delta(LiveUsageDeltaInput {
                printer_id: "printer_1",
                session_key: "subtask:included-live",
                job_name: Some("Included live job"),
                print_type: Some("cloud"),
                spool_id: "owned_1",
                used_grams: 40,
                observed_at: Some("2026-05-17T20:30:00Z"),
                defer_initial_delta: false,
            })
            .map_err(|error| error.to_string())?;
            db.connection()
                .execute(
                    "UPDATE printer_live_usage_sessions
                     SET finished_at = datetime('now', '-1 day'),
                         last_seen_at = datetime('now', '-1 day'),
                         status = 'COMPLETED',
                         success = 1
                     WHERE session_key = 'subtask:included-live'",
                    [],
                )
                .map_err(|error| error.to_string())?;

            db.record_live_usage_delta(LiveUsageDeltaInput {
                printer_id: "printer_1",
                session_key: "subtask:cutoff-live",
                job_name: Some("Cutoff live job"),
                print_type: Some("cloud"),
                spool_id: "owned_1",
                used_grams: 90,
                observed_at: Some("2026-05-17T20:30:00Z"),
                defer_initial_delta: false,
            })
            .map_err(|error| error.to_string())?;
            db.connection()
                .execute(
                    "UPDATE printer_live_usage_sessions
                     SET finished_at = strftime('%Y-%m-%dT00:00:00Z', datetime('now', '-30 days')),
                         last_seen_at = strftime('%Y-%m-%dT00:00:00Z', datetime('now', '-30 days')),
                         status = 'COMPLETED',
                         success = 1
                     WHERE session_key = 'subtask:cutoff-live'",
                    [],
                )
                .map_err(|error| error.to_string())?;

            let stats = StatisticsEngine::open(&db_path).map_err(|error| error.to_string())?;
            let overview = stats
                .inventory_overview()
                .map_err(|error| error.to_string())?;

            assert_eq!(overview.total_consumption_30d, 40);
            assert_eq!(overview.owned_consumption_30d, 40);

            Ok(())
        })();

        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!(
                "inventory_overview_normalizes_live_usage_timestamps_for_30_day_cutoff failed: {message}"
            );
        }
    }

    #[test]
    fn printer_overview_normalizes_manual_and_live_timestamps_before_selecting_latest_job() {
        let db_path = temp_db_path("printer-last-job-normalized");

        let result = (|| -> Result<(), String> {
            let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
            db.apply_schema().map_err(|error| error.to_string())?;

            let master_id = db
                .upsert_manual_master(ManualMasterInput {
                    material: "PLA",
                    filament_name: "Basic",
                    color_name: "Red",
                    hex_color: Some("#ff5544"),
                    product_url: None,
                    vendor: Some("Generic"),
                    default_weight: Some(1000),
                })
                .map_err(|error| error.to_string())?;

            db.insert_spool(&SpoolRow {
                id: "owned_1".to_string(),
                master_id,
                qr_code: None,
                rfid_tag: None,
                rfid_observed_at: None,
                status: "IN_USE".to_string(),
                ownership_type: "OWNED".to_string(),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                current_weight_g: Some(650),
                remaining_g: Some(650),
                spool_tare_weight_g: None,
                location_id: None,
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                last_used_at: None,

                purchase_currency: None,

                supplier_reference: None,
                purchase_price_batch_locked: false,
                purchase_price_source: None,
            })
            .map_err(|error| error.to_string())?;

            db.upsert_printer_with_ams("printer_1", "P1S", "P1S", 1, 4)
                .map_err(|error| error.to_string())?;
            db.insert_print_job("printer_1", "owned_1", Some("Manual latest"), 50, true)
                .map_err(|error| error.to_string())?;
            db.connection()
                .execute(
                    "UPDATE print_jobs
                     SET started_at = datetime('now', '-5 minutes'),
                         ended_at = datetime('now')
                     WHERE job_name = 'Manual latest'",
                    [],
                )
                .map_err(|error| error.to_string())?;

            db.record_live_usage_delta(LiveUsageDeltaInput {
                printer_id: "printer_1",
                session_key: "subtask:old-live",
                job_name: Some("Older live job"),
                print_type: Some("cloud"),
                spool_id: "owned_1",
                used_grams: 20,
                observed_at: Some("2026-05-17T20:30:00Z"),
                defer_initial_delta: false,
            })
            .map_err(|error| error.to_string())?;
            db.connection()
                .execute(
                    "UPDATE printer_live_usage_sessions
                     SET finished_at = strftime('%Y-%m-%dT00:00:00Z', datetime('now')),
                         last_seen_at = strftime('%Y-%m-%dT00:00:00Z', datetime('now')),
                         status = 'COMPLETED',
                         success = 1
                     WHERE session_key = 'subtask:old-live'",
                    [],
                )
                .map_err(|error| error.to_string())?;

            let manual_ended_at: String = db
                .connection()
                .query_row(
                    "SELECT ended_at FROM print_jobs WHERE job_name = 'Manual latest'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|error| error.to_string())?;
            let overview = db
                .list_printer_overview()
                .map_err(|error| error.to_string())?;

            assert_eq!(overview[0].usage.total_jobs, 2);
            assert_eq!(
                overview[0].usage.last_job_at.as_deref(),
                Some(manual_ended_at.as_str())
            );

            Ok(())
        })();

        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!(
                "printer_overview_normalizes_manual_and_live_timestamps_before_selecting_latest_job failed: {message}"
            );
        }
    }

    #[test]
    fn ten_subgram_file_jobs_aggregate_exact_mass_for_reports_and_cost(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let path = temp_db_path("subgram-file-reports");
        let db = FilamentDatabase::open(&path)?;
        db.apply_schema()?;
        db.upsert_printer_with_ams("p1", "P1S", "P1S", 1, 4)?;
        let conn = db.connection();
        conn.execute_batch(
            "INSERT INTO filament_master_list(id,material,filament_name,color_name,vendor)
             VALUES ('pla','PLA','Basic','Red','Generic');
             INSERT INTO filament_spools(id,master_id,status,ownership_type,initial_weight_g,remaining_g,purchase_price,purchase_currency)
             VALUES ('roll','pla','ASSIGNED','OWNED',1000,996,100,'NOK');"
        )?;
        let day = |offset: &str| -> rusqlite::Result<String> {
            conn.query_row(
                "SELECT strftime('%Y-%m-%dT00:00:00Z','now',?1)",
                [offset],
                |row| row.get(0),
            )
        };
        let first = day("-3 days")?;
        let second = day("-1 day")?;
        let end = day("+1 day")?;
        for i in 0..10 {
            let id = format!("file-{i}");
            let at = if i < 6 { &first } else { &second };
            conn.execute(
                "INSERT INTO printer_live_usage_sessions
                 (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,total_used_g,
                  plate_usage_source,plate_estimated_mg,plate_evidence_json)
                 VALUES (?1,'p1',?1,?2,?2,?2,'COMPLETED',1,0,'plate',400,json_object('file_usage_settled',json('true')))",
                params![id, at],
            )?;
            conn.execute(
                "INSERT INTO printer_live_usage_session_spools(id,session_id,spool_id,used_g,plate_added_mg)
                 VALUES (?1,?1,'roll',0,400)", [&id],
            )?;
        }
        let engine = StatisticsEngine::open(&path)?;
        let printer = &db.list_printer_overview()?[0].usage;
        assert_eq!((printer.total_jobs, printer.total_used_g), (10, 4));
        let stock = db.inventory_overview()?;
        assert_eq!(
            (
                stock.total_consumption_30d,
                stock.owned_consumption_30d,
                stock.total_consumption_12m
            ),
            (4, 4, 4)
        );
        assert_eq!(engine.top_materials(1)?[0].used_grams, 4);
        let report = engine.period_report(&StatisticsPeriod {
            start_at_utc: first.clone(),
            end_at_utc: end,
        })?;
        assert_eq!(
            (
                report.total_jobs,
                report.successful_jobs,
                report.total_used_g,
                report.owned_used_g
            ),
            (10, 10, 4, 4)
        );
        assert_eq!(
            (
                report.printer_usage[0].total_jobs,
                report.printer_usage[0].total_used_g
            ),
            (10, 4)
        );
        assert_eq!(
            (
                report.filament_consumption[0].jobs,
                report.filament_consumption[0].used_grams
            ),
            (10, 4)
        );
        let priced = report.value_cost.unwrap();
        assert_eq!(
            (
                priced.material_cost.coverage.valued_rows,
                priced.material_cost.coverage.covered_grams
            ),
            (10, 4)
        );
        assert!((priced.material_cost.totals[0].amount - 0.40).abs() < 1e-10);
        assert!(priced
            .material_cost_trace
            .iter()
            .all(|row| row.used_g == Some(0) && (row.amount.unwrap() - 0.04).abs() < 1e-10));
        let earlier = engine.period_report(&StatisticsPeriod {
            start_at_utc: first,
            end_at_utc: second,
        })?;
        assert_eq!((earlier.total_jobs, earlier.total_used_g), (6, 2));
        assert!((earlier.value_cost.unwrap().material_cost.totals[0].amount - 0.24).abs() < 1e-10);
        let original: (i64,i64,i64) = conn.query_row(
            "SELECT COUNT(*), SUM(total_used_g), (SELECT remaining_g FROM filament_spools WHERE id='roll')
             FROM printer_live_usage_sessions WHERE plate_estimated_mg=400", [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))
        )?;
        assert_eq!(original, (10, 0, 996));

        // A mixed settlement can already contain weight-based usage. Its partial
        // file estimate must never displace the three grams that were posted.
        conn.execute_batch(
            "INSERT INTO printer_live_usage_sessions
             (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,total_used_g,
              plate_usage_source,plate_estimated_mg,plate_evidence_json) VALUES
             ('mixed','p1','mixed','2020-01-01','2020-01-01','2020-01-01','COMPLETED',1,3,
              'plate_with_observed_weight',400,json_object('file_usage_settled',json('false')));
             INSERT INTO printer_live_usage_session_spools(id,session_id,spool_id,used_g,plate_added_mg)
             VALUES ('part-mixed','mixed','roll',3,400);"
        )?;
        let mixed = engine.period_report(&StatisticsPeriod {
            start_at_utc: "2020-01-01T00:00:00Z".into(),
            end_at_utc: "2020-01-02T00:00:00Z".into(),
        })?;
        assert_eq!(
            (
                mixed.total_jobs,
                mixed.total_used_g,
                mixed.filament_consumption[0].used_grams
            ),
            (1, 3, 3)
        );
        assert!((mixed.value_cost.unwrap().material_cost.totals[0].amount - 0.30).abs() < 1e-10);
        assert_eq!(db.list_printer_overview()?[0].usage.total_used_g, 7);
        drop(engine);
        drop(db);
        std::fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn large_legacy_gram_totals_stay_exact_alongside_fractional_file_jobs(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let db = FilamentDatabase::open(":memory:")?;
        db.apply_schema()?;
        db.upsert_printer_with_ams("p1", "P1S", "P1S", 1, 4)?;
        let conn = db.connection();
        conn.execute_batch(
            "INSERT INTO filament_master_list(id,material,filament_name,color_name) VALUES ('pla','PLA','Basic','Blue');
             INSERT INTO filament_spools(id,master_id,status) VALUES ('roll','pla','ASSIGNED');"
        )?;
        let grams = i64::MAX / 3;
        conn.execute(
            "INSERT INTO print_jobs(id,printer_id,spool_id,started_at,material_used_g,success)
                      VALUES ('manual','p1','roll','2026-01-01',?1,1)",
            [grams],
        )?;
        conn.execute("INSERT INTO printer_live_usage_sessions
                      (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,total_used_g,success)
                      VALUES ('legacy','p1','legacy','2026-01-01','2026-01-01','2026-01-01','COMPLETED',?1,1)", [grams])?;
        conn.execute(
            "INSERT INTO printer_live_usage_session_spools(id,session_id,spool_id,used_g)
                      VALUES ('legacy-part','legacy','roll',?1)",
            [grams],
        )?;
        conn.execute_batch(
            "INSERT INTO printer_live_usage_sessions
             (id,printer_id,session_key,started_at,last_seen_at,finished_at,status,success,total_used_g,
              plate_usage_source,plate_estimated_mg,plate_evidence_json)
             VALUES ('file','p1','file','2026-01-01','2026-01-01','2026-01-01','COMPLETED',1,1,'plate',800,
                     json_object('file_usage_settled',json('true')));
             INSERT INTO printer_live_usage_session_spools(id,session_id,spool_id,used_g,plate_added_mg)
             VALUES ('file-part','file','roll',1,800);"
        )?;
        let expected = grams * 2 + 1;
        assert_eq!(db.list_printer_overview()?[0].usage.total_used_g, expected);
        let engine = StatisticsEngine { conn: db.conn };
        assert_eq!(engine.top_materials(1)?[0].used_grams, expected);
        let report = engine.period_report(&StatisticsPeriod {
            start_at_utc: "2026-01-01T00:00:00Z".into(),
            end_at_utc: "2026-01-02T00:00:00Z".into(),
        })?;
        assert_eq!(
            (report.total_jobs, report.total_used_g, report.owned_used_g),
            (3, expected, expected)
        );
        assert_eq!(report.filament_consumption[0].used_grams, expected);
        assert_eq!(
            report
                .value_cost
                .unwrap()
                .material_cost
                .coverage
                .uncovered_grams,
            expected
        );
        Ok(())
    }

    #[test]
    fn printer_overview_counts_only_live_sessions_with_recorded_spool_usage() {
        let db_path = temp_db_path("printer-live-jobs-with-usage-only");

        let result = (|| -> Result<(), String> {
            let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
            db.apply_schema().map_err(|error| error.to_string())?;

            let master_id = db
                .upsert_manual_master(ManualMasterInput {
                    material: "PLA",
                    filament_name: "Basic",
                    color_name: "Red",
                    hex_color: Some("#ff5544"),
                    product_url: None,
                    vendor: Some("Generic"),
                    default_weight: Some(1000),
                })
                .map_err(|error| error.to_string())?;

            db.insert_spool(&SpoolRow {
                id: "owned_1".to_string(),
                master_id,
                qr_code: None,
                rfid_tag: None,
                rfid_observed_at: None,
                status: "IN_USE".to_string(),
                ownership_type: "OWNED".to_string(),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                current_weight_g: Some(650),
                remaining_g: Some(650),
                spool_tare_weight_g: None,
                location_id: None,
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                last_used_at: None,

                purchase_currency: None,

                supplier_reference: None,
                purchase_price_batch_locked: false,
                purchase_price_source: None,
            })
            .map_err(|error| error.to_string())?;

            db.upsert_printer_with_ams("printer_1", "P1S", "P1S", 1, 4)
                .map_err(|error| error.to_string())?;
            db.touch_live_usage_session(LiveUsageSessionInput {
                printer_id: "printer_1",
                session_key: "subtask:status-only",
                job_name: Some("Status-only carried signal"),
                print_type: Some("cloud"),
                observed_at: Some("2026-05-27T21:41:23Z"),
            })
            .map_err(|error| error.to_string())?;
            db.finish_live_usage_session(
                "printer_1",
                "subtask:status-only",
                Some("2026-05-27T21:41:50Z"),
                true,
            )
            .map_err(|error| error.to_string())?;

            db.record_live_usage_delta(LiveUsageDeltaInput {
                printer_id: "printer_1",
                session_key: "subtask:deferred-zero",
                job_name: Some("Deferred warmup signal"),
                print_type: Some("cloud"),
                spool_id: "owned_1",
                used_grams: 20,
                observed_at: Some("2026-05-27T21:42:16Z"),
                defer_initial_delta: true,
            })
            .map_err(|error| error.to_string())?;
            db.finish_live_usage_session(
                "printer_1",
                "subtask:deferred-zero",
                Some("2026-05-27T21:42:41Z"),
                true,
            )
            .map_err(|error| error.to_string())?;

            db.record_live_usage_delta(LiveUsageDeltaInput {
                printer_id: "printer_1",
                session_key: "subtask:real-live-job",
                job_name: Some("Real live job"),
                print_type: Some("cloud"),
                spool_id: "owned_1",
                used_grams: 42,
                observed_at: Some("2026-05-27T21:45:00Z"),
                defer_initial_delta: false,
            })
            .map_err(|error| error.to_string())?;
            db.finish_live_usage_session(
                "printer_1",
                "subtask:real-live-job",
                Some("2026-05-27T21:55:00Z"),
                true,
            )
            .map_err(|error| error.to_string())?;

            let overview = db
                .list_printer_overview()
                .map_err(|error| error.to_string())?;

            assert_eq!(overview[0].usage.total_jobs, 1);
            assert_eq!(overview[0].usage.successful_jobs, 1);
            assert_eq!(overview[0].usage.failed_jobs, 0);
            assert_eq!(overview[0].usage.total_used_g, 42);

            Ok(())
        })();

        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!(
                "printer_overview_counts_only_live_sessions_with_recorded_spool_usage failed: {message}"
            );
        }
    }

    #[test]
    fn filament_consumption_keeps_owned_and_borrowed_in_rows_separate() {
        let db_path = temp_db_path("consumption-ownership-split");

        let result = (|| -> Result<(), String> {
            let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
            db.apply_schema().map_err(|error| error.to_string())?;

            let master_id = db
                .upsert_manual_master(ManualMasterInput {
                    material: "PLA",
                    filament_name: "Basic",
                    color_name: "Red",
                    hex_color: Some("#ff5544"),
                    product_url: None,
                    vendor: Some("Generic"),
                    default_weight: Some(1000),
                })
                .map_err(|error| error.to_string())?;

            db.insert_spool(&SpoolRow {
                id: "owned_1".to_string(),
                master_id: master_id.clone(),
                qr_code: None,
                rfid_tag: None,
                rfid_observed_at: None,
                status: "IN_USE".to_string(),
                ownership_type: "OWNED".to_string(),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                current_weight_g: Some(640),
                remaining_g: Some(640),
                spool_tare_weight_g: None,
                location_id: None,
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                last_used_at: None,

                purchase_currency: None,

                supplier_reference: None,
                purchase_price_batch_locked: false,
                purchase_price_source: None,
            })
            .map_err(|error| error.to_string())?;

            db.insert_spool(&SpoolRow {
                id: "borrowed_1".to_string(),
                master_id,
                qr_code: None,
                rfid_tag: None,
                rfid_observed_at: None,
                status: "IN_USE".to_string(),
                ownership_type: "borrowed-in".to_string(),
                owner_name: Some("Alice".to_string()),
                owner_contact: Some("alice@example.com".to_string()),
                ownership_note: Some("Prototype batch".to_string()),
                initial_weight_g: Some(900),
                current_weight_g: Some(520),
                remaining_g: Some(520),
                spool_tare_weight_g: None,
                location_id: None,
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                last_used_at: None,

                purchase_currency: None,

                supplier_reference: None,
                purchase_price_batch_locked: false,
                purchase_price_source: None,
            })
            .map_err(|error| error.to_string())?;

            db.upsert_printer_with_ams("printer_1", "P1S", "P1S", 1, 4)
                .map_err(|error| error.to_string())?;
            db.insert_print_job("printer_1", "owned_1", Some("Owned job"), 120, true)
                .map_err(|error| error.to_string())?;
            db.insert_print_job("printer_1", "borrowed_1", Some("Borrowed job"), 65, true)
                .map_err(|error| error.to_string())?;
            db.record_live_usage_delta(LiveUsageDeltaInput {
                printer_id: "printer_1",
                session_key: "subtask:live-owned",
                job_name: Some("Live owned job"),
                print_type: Some("cloud"),
                spool_id: "owned_1",
                used_grams: 30,
                observed_at: Some("2026-05-17T20:30:00Z"),
                defer_initial_delta: false,
            })
            .map_err(|error| error.to_string())?;

            let stats = StatisticsEngine::open(&db_path).map_err(|error| error.to_string())?;
            let rows = stats
                .filament_consumption(20, Some("printer_1"))
                .map_err(|error| error.to_string())?;

            assert_eq!(rows.len(), 2);

            let owned = rows
                .iter()
                .find(|row| row.ownership_type == "OWNED")
                .ok_or_else(|| "missing owned filament consumption row".to_string())?;
            assert_eq!(owned.owner_name, None);
            assert_eq!(owned.used_grams, 150);
            assert_eq!(owned.jobs, 2);

            let borrowed = rows
                .iter()
                .find(|row| row.ownership_type == "BORROWED_IN")
                .ok_or_else(|| "missing borrowed-in filament consumption row".to_string())?;
            assert_eq!(borrowed.owner_name.as_deref(), Some("Alice"));
            assert_eq!(borrowed.used_grams, 65);
            assert_eq!(borrowed.jobs, 1);

            Ok(())
        })();

        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!(
                "filament_consumption_keeps_owned_and_borrowed_in_rows_separate test failed: {message}"
            );
        }
    }

    #[test]
    fn live_usage_can_defer_first_warmup_delta_until_session_has_a_baseline() {
        let db_path = temp_db_path("live-usage-warmup-baseline");

        let result = (|| -> Result<(), String> {
            let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
            db.apply_schema().map_err(|error| error.to_string())?;

            let master_id = db
                .upsert_manual_master(ManualMasterInput {
                    material: "PLA",
                    filament_name: "Matte",
                    color_name: "Black",
                    hex_color: Some("#111111"),
                    product_url: None,
                    vendor: Some("Bambu"),
                    default_weight: Some(1000),
                })
                .map_err(|error| error.to_string())?;
            db.insert_spool(&SpoolRow {
                id: "spool_1".to_string(),
                master_id,
                qr_code: None,
                rfid_tag: Some("tray-rfid-1".to_string()),
                rfid_observed_at: None,
                status: "IN_USE".to_string(),
                ownership_type: "OWNED".to_string(),
                owner_name: None,
                owner_contact: None,
                ownership_note: None,
                initial_weight_g: Some(1000),
                current_weight_g: Some(950),
                remaining_g: Some(950),
                spool_tare_weight_g: None,
                location_id: None,
                home_location_id: None,
                purchase_date: None,
                purchase_price: None,
                batch_code: None,
                last_used_at: None,

                purchase_currency: None,

                supplier_reference: None,
                purchase_price_batch_locked: false,
                purchase_price_source: None,
            })
            .map_err(|error| error.to_string())?;
            db.upsert_printer_with_ams("printer_1", "P1S", "Brutus", 1, 4)
                .map_err(|error| error.to_string())?;

            db.record_live_usage_delta(LiveUsageDeltaInput {
                printer_id: "printer_1",
                session_key: "subtask:958477605",
                job_name: Some("P1S X1C P1P"),
                print_type: Some("cloud"),
                spool_id: "spool_1",
                used_grams: 20,
                observed_at: Some("2026-05-18T17:46:40Z"),
                defer_initial_delta: true,
            })
            .map_err(|error| error.to_string())?;
            assert_eq!(
                db.list_printer_overview()
                    .map_err(|error| error.to_string())?[0]
                    .usage
                    .total_used_g,
                0
            );

            db.record_live_usage_delta(LiveUsageDeltaInput {
                printer_id: "printer_1",
                session_key: "subtask:958477605",
                job_name: Some("P1S X1C P1P"),
                print_type: Some("cloud"),
                spool_id: "spool_1",
                used_grams: 70,
                observed_at: Some("2026-05-18T19:35:55Z"),
                defer_initial_delta: true,
            })
            .map_err(|error| error.to_string())?;
            let overview = db
                .list_printer_overview()
                .map_err(|error| error.to_string())?;
            assert_eq!(overview[0].usage.total_used_g, 70);
            assert_eq!(overview[0].usage.total_jobs, 1);

            Ok(())
        })();

        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!(
                "live_usage_can_defer_first_warmup_delta_until_session_has_a_baseline failed: {message}"
            );
        }
    }

    #[test]
    fn period_report_uses_inclusive_start_and_exclusive_end_for_all_breakdowns() {
        let db_path = temp_db_path("period-half-open-boundaries");

        let result = (|| -> Result<(), String> {
            let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
            db.apply_schema().map_err(|error| error.to_string())?;
            let master_id = db
                .upsert_manual_master(ManualMasterInput {
                    material: "PLA",
                    filament_name: "Basic",
                    color_name: "Red",
                    hex_color: Some("#ff0000"),
                    product_url: None,
                    vendor: Some("Generic"),
                    default_weight: Some(1000),
                })
                .map_err(|error| error.to_string())?;
            db.connection()
                .execute(
                    "INSERT INTO filament_spools (
                        id, master_id, status, ownership_type,
                        initial_weight_g, current_weight_g, remaining_g
                     ) VALUES
                        ('period_owned', ?1, 'IN_USE', 'OWNED', 1000, 800, 800),
                        ('period_borrowed', ?1, 'IN_USE', 'BORROWED_IN', 1000, 800, 800)",
                    params![master_id],
                )
                .map_err(|error| error.to_string())?;
            db.upsert_printer_with_ams("period_printer", "P1S", "Period printer", 1, 4)
                .map_err(|error| error.to_string())?;
            db.upsert_printer_with_ams("idle_printer", "A1", "Idle printer", 1, 4)
                .map_err(|error| error.to_string())?;

            for (name, spool_id, grams, success, started_at) in [
                (
                    "Before start",
                    "period_owned",
                    10,
                    true,
                    "2026-07-31T23:59:59Z",
                ),
                ("At start", "period_owned", 20, true, "2026-08-01T00:00:00Z"),
                (
                    "Before end",
                    "period_borrowed",
                    30,
                    false,
                    "2026-08-01T23:59:59Z",
                ),
                ("At end", "period_owned", 40, true, "2026-08-02T00:00:00Z"),
            ] {
                db.insert_print_job("period_printer", spool_id, Some(name), grams, success)
                    .map_err(|error| error.to_string())?;
                db.connection()
                    .execute(
                        "UPDATE print_jobs SET started_at = ?1 WHERE job_name = ?2",
                        params![started_at, name],
                    )
                    .map_err(|error| error.to_string())?;
            }

            db.record_live_usage_delta(LiveUsageDeltaInput {
                printer_id: "period_printer",
                session_key: "period:inside-live",
                job_name: Some("Inside live"),
                print_type: Some("cloud"),
                spool_id: "period_owned",
                used_grams: 50,
                observed_at: Some("2026-08-01T12:00:00Z"),
                defer_initial_delta: false,
            })
            .map_err(|error| error.to_string())?;
            db.finish_live_usage_session(
                "period_printer",
                "period:inside-live",
                Some("2026-08-01T12:30:00Z"),
                true,
            )
            .map_err(|error| error.to_string())?;

            db.record_live_usage_delta(LiveUsageDeltaInput {
                printer_id: "period_printer",
                session_key: "period:end-live",
                job_name: Some("End live"),
                print_type: Some("cloud"),
                spool_id: "period_borrowed",
                used_grams: 60,
                observed_at: Some("2026-08-02T00:00:00Z"),
                defer_initial_delta: false,
            })
            .map_err(|error| error.to_string())?;
            db.finish_live_usage_session(
                "period_printer",
                "period:end-live",
                Some("2026-08-02T00:00:00Z"),
                true,
            )
            .map_err(|error| error.to_string())?;

            let report = StatisticsEngine::open(&db_path)
                .map_err(|error| error.to_string())?
                .period_report(&StatisticsPeriod {
                    start_at_utc: "2026-08-01T00:00:00Z".to_string(),
                    end_at_utc: "2026-08-02T00:00:00Z".to_string(),
                })
                .map_err(|error| error.to_string())?;

            assert_eq!(report.total_used_g, 100);
            assert_eq!(report.owned_used_g, 70);
            assert_eq!(report.borrowed_in_used_g, 30);
            assert_eq!(report.total_jobs, 3);
            assert_eq!(report.successful_jobs, 2);
            assert_eq!(report.failed_jobs, 1);

            let printer = report
                .printer_usage
                .iter()
                .find(|row| row.printer_id == "period_printer")
                .ok_or_else(|| "missing selected-period printer row".to_string())?;
            assert_eq!(printer.total_used_g, report.total_used_g);
            assert_eq!(printer.total_jobs, report.total_jobs);
            assert_eq!(printer.successful_jobs, report.successful_jobs);
            assert_eq!(printer.failed_jobs, report.failed_jobs);
            let idle = report
                .printer_usage
                .iter()
                .find(|row| row.printer_id == "idle_printer")
                .ok_or_else(|| "missing idle configured printer row".to_string())?;
            assert_eq!(idle.total_used_g, 0);
            assert_eq!(idle.total_jobs, 0);

            assert_eq!(
                report
                    .filament_consumption
                    .iter()
                    .map(|row| row.used_grams)
                    .sum::<i64>(),
                report.total_used_g
            );
            let owned = report
                .filament_consumption
                .iter()
                .find(|row| row.ownership_type == "OWNED")
                .ok_or_else(|| "missing owned period breakdown".to_string())?;
            assert_eq!((owned.used_grams, owned.jobs), (70, 2));
            let borrowed = report
                .filament_consumption
                .iter()
                .find(|row| row.ownership_type == "BORROWED_IN")
                .ok_or_else(|| "missing borrowed period breakdown".to_string())?;
            assert_eq!((borrowed.used_grams, borrowed.jobs), (30, 1));

            Ok(())
        })();

        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!(
                "period_report_uses_inclusive_start_and_exclusive_end_for_all_breakdowns failed: {message}"
            );
        }
    }

    #[test]
    fn period_report_rejects_non_utc_fractional_or_reversed_boundaries() {
        let db_path = temp_db_path("period-validation");
        let result = (|| -> Result<(), String> {
            let db = FilamentDatabase::open(&db_path).map_err(|error| error.to_string())?;
            db.apply_schema().map_err(|error| error.to_string())?;
            let stats = StatisticsEngine::open(&db_path).map_err(|error| error.to_string())?;

            for period in [
                StatisticsPeriod {
                    start_at_utc: "2026-08-01T00:00:00+02:00".to_string(),
                    end_at_utc: "2026-08-02T00:00:00Z".to_string(),
                },
                StatisticsPeriod {
                    start_at_utc: "2026-08-01T00:00:00.001Z".to_string(),
                    end_at_utc: "2026-08-02T00:00:00Z".to_string(),
                },
                StatisticsPeriod {
                    start_at_utc: "2026-08-02T00:00:00Z".to_string(),
                    end_at_utc: "2026-08-02T00:00:00Z".to_string(),
                },
            ] {
                assert!(matches!(
                    stats.period_report(&period),
                    Err(StatisticsPeriodError::InvalidPeriod(_))
                ));
            }
            Ok(())
        })();

        let _ = std::fs::remove_file(&db_path);
        if let Err(message) = result {
            panic!("period_report_rejects_invalid_boundaries failed: {message}");
        }
    }
}
