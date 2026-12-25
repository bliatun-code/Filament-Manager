//! Recovery sources are obtained on the library authority. The project stores
//! the bounded result of parsing a slice, never the toolpath or slot/roll IDs.
use super::{
    base, checked_allocation, decode, invalid, recovery_layers, valid_file_name, witnessed_job,
    BambuPrintPlate, FilamentDatabase, InventoryError, InventoryResult, Plan,
};
use crate::backend::{database_project_library::digest, database_project_runs::ProjectRun};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct RecoveryFile {
    pub layers: i64,
    pub plate: BambuPrintPlate,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProjectSlice {
    pub imported_at: i64,
    pub files: Vec<RecoveryFile>,
}

impl ProjectSlice {
    pub fn valid(&self) -> bool {
        let Some(first) = self.files.first() else {
            return false;
        };
        let hash = &first.plate.content_sha256;
        let mut indices = BTreeSet::new();
        self.imported_at > 0
            && self.files.len() <= 64
            && valid_file_name(&first.plate.file_name)
            && first
                .plate
                .file_name
                .to_ascii_lowercase()
                .ends_with(".gcode.3mf")
            && digest(hash)
            && self.files.iter().all(|file| {
                let plate = &file.plate;
                file.layers > 0
                    && indices.insert(plate.plate_index)
                    && &plate.content_sha256 == hash
                    && plate.file_name == first.plate.file_name
                    && plate.objects.is_empty()
                    && (1..=256).contains(&plate.filaments.len())
                    && Plan::from_plate(plate).is_some_and(|plan| plan.total_mg > 0)
            })
            && serde_json::to_vec(self).is_ok_and(|data| data.len() <= 262144)
    }
}

#[derive(Serialize, Deserialize)]
pub struct SavedUsage {
    pub file: RecoveryFile,
    // Permission to compare against a fresh, independent printer download.
    // Even a matching project basename, layer count and feeder set are not proof.
    pub compare_printer: bool,
}

#[derive(PartialEq)]
pub struct RecoveryJob {
    pub name: String,
    pub plate: i64,
    pub layers: i64,
    pub finished: String,
}

fn journal_link(
    prefs: &BTreeMap<String, String>,
    project: &str,
    printer: &str,
    session: &str,
    index: i64,
    finished: &str,
    strict: bool,
) -> bool {
    let prefix = format!("plates:{project}:");
    prefs.iter().any(|(key, raw)| {
        let Some(field) = key.strip_prefix(&prefix) else {
            return false;
        };
        let plate = field
            .strip_prefix("round:")
            .and_then(|s| s.split_once(':'))
            .filter(|(round, _)| round.parse::<u32>().is_ok())
            .map(|(_, p)| p)
            .unwrap_or(field);
        if plate.parse::<i64>().ok() != Some(index) {
            return false;
        }
        let Ok(data) = serde_json::from_str::<Value>(raw) else {
            return false;
        };
        data["version"] == 1
            && data["value"].as_array().is_some_and(|entries| {
                entries.iter().any(|e| {
                    let run = &e["run"];
                    e["stage"] == "completed"
                        && run["id"] == session
                        && (run["printerId"] == printer || (!strict && run["printerId"].is_null()))
                        && run["finished"] == finished
                        && run["failed"] != true
                        && (run["grams"].is_null() || run["grams"].as_f64() == Some(0.0))
                })
            })
    })
}

impl FilamentDatabase {
    /// Derive every FTPS path component from historical observations on the
    /// Host. Never fetch an arbitrary file named by a desktop.
    pub fn recovery_job(
        &self,
        printer: &str,
        session: &str,
    ) -> InventoryResult<Option<RecoveryJob>> {
        let row = self
            .connection()
            .query_row(
                "SELECT job_name,plate_evidence_json,strftime('%Y-%m-%dT%H:%M:%fZ',finished_at)
              FROM printer_live_usage_sessions WHERE printer_id=?1 AND id=?2
              AND status='COMPLETED' AND success=1 AND source='BAMBU_LIVE'
              AND julianday(finished_at) IS NOT NULL AND job_name IS NOT NULL
              AND plate_evidence_json IS NOT NULL AND total_used_g=0 AND plate_usage_source IS NULL
              AND plate_estimated_mg IS NULL AND NOT EXISTS(
                SELECT 1 FROM printer_live_usage_session_spools WHERE session_id=?2)",
                params![printer, session],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((name, raw, finished)) = row else {
            return Ok(None);
        };
        if recovery_layers(self.connection(), session, Some(&name), Some(&raw))?.is_none() {
            return Ok(None);
        }
        Ok(
            witnessed_job(&name, &decode(Some(&raw))?).map(|(name, plate, layers)| RecoveryJob {
                name,
                plate,
                layers,
                finished,
            }),
        )
    }

    /// Verify the digest referenced by the current import. Older clients may
    /// replace estimates or the model without supplying a new slice.
    pub(crate) fn current_project_slice(
        &self,
        project: &str,
    ) -> InventoryResult<Option<ProjectSlice>> {
        if !digest(project) {
            return Err(invalid());
        }
        let data = self.connection().query_row(
            "SELECT usage_slice, json_extract(model,'$.project.slicedDigest'),
                 json_extract(model,'$.project.filename'),json_extract(model,'$.project.modelDigest'),
                 json_extract(preferences,?2),json_extract(model,'$.project.plates')
             FROM project_library WHERE id=?1 AND deleted=0 AND usage_slice IS NOT NULL",
            params![project,format!("$.\"plates:{project}:estimates\"")],
            |r| Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,String>(2)?,
                    r.get::<_,Option<String>>(3)?,r.get::<_,Option<String>>(4)?,r.get::<_,String>(5)?))).optional()?;
        let Some((raw, sliced, filename, model, estimates, plates)) = data else {
            return Ok(None);
        };
        let slice: ProjectSlice = serde_json::from_str(&raw).map_err(|_| invalid())?;
        if !slice.valid() {
            return Err(invalid());
        }
        let hash = &slice.files[0].plate.content_sha256;
        let matches = if let Some(raw) = estimates {
            let plates = serde_json::from_str::<Vec<Value>>(&plates).map_err(|_| invalid())?;
            serde_json::from_str::<Value>(&raw).is_ok_and(|v| {
                v["version"] == 1
                    && v["value"][0]["sliceDigest"].as_str() == Some(hash)
                    && v["value"].as_array().is_some_and(|estimates| {
                        estimates.len() == plates.len()
                            && plates.iter().all(|plate| {
                                plate["exportKey"].as_str().is_some_and(digest)
                                    && estimates.iter().any(|estimate| {
                                        estimate["index"] == plate["index"]
                                            && estimate["exportKey"] == plate["exportKey"]
                                    })
                            })
                    })
            })
        } else if let Some(sliced) = sliced {
            &sliced == hash
        } else {
            filename.to_ascii_lowercase().ends_with(".gcode.3mf")
                && model.is_none()
                && project == hash
        };
        Ok(matches.then_some(slice))
    }

    pub fn usable_recovery_file(
        &self,
        printer: &str,
        session: &str,
        file: &RecoveryFile,
    ) -> InventoryResult<bool> {
        match checked_allocation(
            self.connection(),
            printer,
            session,
            &file.plate,
            file.layers,
        ) {
            Ok(parts) => Ok(parts.is_some()),
            Err(InventoryError::InvalidOperation {
                code: "common.invalid_request",
                ..
            }) => Ok(false),
            Err(error) => Err(error),
        }
    }

    pub fn saved_print_usage(
        &self,
        project: &str,
        printer: &str,
        session: &str,
    ) -> InventoryResult<Option<SavedUsage>> {
        let Some(job) = self.recovery_job(printer, session)? else {
            return Ok(None);
        };
        let Some(slice) = self.current_project_slice(project)? else {
            return Ok(None);
        };
        let Some(file) = slice.files.into_iter().find(|f| {
            f.plate.plate_index == job.plate
                && f.layers == job.layers
                && base(&f.plate.file_name) == base(&job.name)
        }) else {
            return Ok(None);
        };
        let (prefs, prior): (Option<String>, bool) = self.connection().query_row(
            "SELECT preferences, EXISTS(SELECT 1 FROM printer_live_usage_sessions u
                WHERE u.id=?2 AND u.printer_id=?3 AND unixepoch(u.started_at)>?4
                AND NOT EXISTS(SELECT 1 FROM printer_live_usage_sessions v
                    WHERE v.printer_id=u.printer_id AND v.id<>u.id
                    AND (v.status='RUNNING' OR julianday(v.started_at)>=julianday(u.started_at))))
             FROM project_library WHERE id=?1 AND deleted=0",
            params![project, session, printer, slice.imported_at],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let linked = prefs
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .is_some_and(|p| {
                journal_link(
                    &p,
                    project,
                    printer,
                    session,
                    job.plate,
                    &job.finished,
                    true,
                )
            });
        if !linked || !self.usable_recovery_file(printer, session, &file)? {
            return Ok(None);
        }
        Ok(Some(SavedUsage {
            file,
            compare_printer: prior,
        }))
    }

    // Older journal entries can lack a printer ID. A manual review may rely
    // on the unique session ID and its stored printer, never the display name.
    // Automatic recovery above always requires a complete journal entry.
    fn linked_session(
        &self,
        project: &str,
        printer: &str,
        session: &str,
        plate: i64,
        finished: &str,
    ) -> InventoryResult<bool> {
        let prefs = self
            .connection()
            .query_row(
                "SELECT preferences FROM project_library WHERE id=?1 AND deleted=0",
                [project],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
        Ok(prefs
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .is_some_and(|p| journal_link(&p, project, printer, session, plate, finished, false)))
    }

    /// Targeted fallback for prints outside the recent jobs window.
    pub fn linked_print_run(
        &self,
        project: &str,
        printer: &str,
        session: &str,
    ) -> InventoryResult<Option<ProjectRun>> {
        if let Some(run) = self.project_run(printer, session)?
            && run.success
            && let Some(plate) = run.plate
            && self.linked_session(project, printer, session, plate, &run.finished)?
        {
            return Ok(Some(run));
        }
        Ok(None)
    }

    /// The reviewed printer file or manual upload may have been open while
    /// a different desktop unlinked the job. Check the journal at commit.
    pub fn record_reviewed_usage(
        &self,
        project: Option<&str>,
        printer: &str,
        session: &str,
        file: &RecoveryFile,
        picture: Option<&[u8]>,
    ) -> InventoryResult<bool> {
        let Some(project) = project else {
            return self.record_missing_print_usage(
                printer,
                session,
                &file.plate,
                file.layers,
                picture,
            );
        };
        self.record_usage_when(printer, session, &file.plate, file.layers, picture, |db| {
            let job = db.recovery_job(printer, session)?.ok_or_else(invalid)?;
            if !db.linked_session(project, printer, session, job.plate, &job.finished)? {
                return Err(invalid());
            }
            Ok(())
        })
    }

    /// A user may confirm a single checked source. Automatic repair requires
    /// both a pre-existing project slice and an independently fetched exact
    /// copy. Revalidate the link, source and latest execution inside the same
    /// immediate transaction as the history-only allocation.
    pub fn record_project_usage(
        &self,
        project: &str,
        printer: &str,
        session: &str,
        digest: &str,
        printer_file: Option<&RecoveryFile>,
    ) -> InventoryResult<bool> {
        let saved = self
            .saved_print_usage(project, printer, session)?
            .ok_or_else(invalid)?;
        let file = printer_file.unwrap_or(&saved.file);
        self.record_usage_when(printer, session, &file.plate, file.layers, None, |db| {
            let current = db
                .saved_print_usage(project, printer, session)?
                .ok_or_else(invalid)?;
            if current.file.plate.content_sha256 != digest
                || file.plate.content_sha256 != digest
                || current.file.layers != file.layers
                || base(&current.file.plate.file_name) != base(&file.plate.file_name)
                || Plan::from_plate(&current.file.plate) != Plan::from_plate(&file.plate)
                || printer_file.is_some() && !current.compare_printer
            {
                return Err(invalid());
            }
            Ok(())
        })
    }
}
