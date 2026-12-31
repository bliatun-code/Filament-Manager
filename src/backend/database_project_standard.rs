//! A current standard can estimate a verified archive's cost for display.
//! This does not identify an inventory spool or establish a purchase price.
use crate::backend::{
    bambu_print_plate::{BambuPrintPlate, BambuPrintPlateFilament},
    filament_standards::FilamentStandardsSnapshot,
};
use std::collections::{BTreeMap, BTreeSet};

fn series(filament: &BambuPrintPlateFilament) -> Option<&str> {
    if filament.vendor.as_deref()? != "Bambu Lab"
        || !matches!(
            filament.profile_id.as_deref()?.as_bytes(),
            [b'G', b'F', b'A'..=b'Z', b'0'..=b'9', b'0'..=b'9']
        )
    {
        return None;
    }
    let name = filament.profile_name.as_deref()?.strip_prefix("Bambu ")?;
    let name = match name.split_once(" @BBL ") {
        Some((name, printer)) if !printer.trim().is_empty() && !printer.contains('@') => name,
        Some(_) => return None,
        None => name,
    };
    (!name.is_empty() && !name.contains('@')).then_some(name)
}

fn milligrams(grams: f64) -> Option<i64> {
    let mg = grams * 1000.0;
    // Permit binary float noise, never silently price a rounded-off fraction.
    ((0.0..=1_000_000.0).contains(&grams) && (mg - mg.round()).abs() < 1e-6)
        .then(|| mg.round() as i64)
}

pub(super) fn standard_cost(
    snapshot: &FilamentStandardsSnapshot,
    plate: &BambuPrintPlate,
) -> Option<BTreeMap<String, f64>> {
    let total = milligrams(plate.weight_g)?;
    if total == 0 || plate.filaments.is_empty() || plate.filaments.len() > 256 {
        return None;
    }
    if !snapshot.settings_valid {
        return None;
    }
    let mut remaining = total;
    let mut positions = BTreeSet::new();
    let mut profiles = BTreeMap::new();
    let mut costs = BTreeMap::<String, f64>::new();
    for filament in &plate.filaments {
        if !(1..=256).contains(&filament.filament_id) || !positions.insert(filament.filament_id) {
            return None;
        }
        if filament.used_g == 0.0 {
            continue;
        }
        let mg = milligrams(filament.used_g)?;
        if mg == 0 || mg > remaining {
            return None;
        }
        remaining -= mg;
        let name = series(filament)?;
        let material = filament.material.as_deref()?;
        // A sliced profile does not tell us the nominal package weight.
        let mut matches = snapshot.settings.price_standards.iter().filter(|standard| {
            standard.vendor == "Bambu Lab"
                && standard.material == material
                && standard.filament_name == name
        });
        let standard = matches.next()?;
        if matches.next().is_some()
            || profiles
                .insert(filament.profile_id.as_deref()?, &standard.group_key)
                .is_some_and(|previous| previous != &standard.group_key)
        {
            return None;
        }
        let amount = costs.entry(standard.currency.clone()).or_default();
        *amount += standard.price * mg as f64 / (standard.nominal_weight_g as f64 * 1000.0);
        if !amount.is_finite() {
            return None;
        }
    }
    (remaining == 0).then_some(costs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::database_core::FilamentDatabase;
    use crate::backend::filament_standards::{
        filament_price_group_key, FilamentPriceStandard, FilamentStandardsSettings,
    };
    use rusqlite::params;

    fn library(groups: &[(&str, i64, f64, &str)]) -> FilamentDatabase {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        let mut settings = FilamentStandardsSettings::default();
        for (i, &(name, weight, price, currency)) in groups.iter().enumerate() {
            let key = i.to_string();
            db.connection()
                .execute(
                    "INSERT INTO filament_master_list (id,vendor,material,filament_name,color_name,default_weight)
                     VALUES (?1,'Bambu','PLA',?2,'White ' || ?1,?3)",
                    params![key, name, weight],
                )
                .unwrap();
            db.connection()
                .execute(
                    "INSERT INTO filament_spools(id,master_id,status,ownership_type,initial_weight_g)
                     VALUES(?1,?1,'EMPTY','OWNED',?2)",
                    params![key, weight],
                )
                .unwrap();
            settings.price_standards.push(FilamentPriceStandard {
                group_key: filament_price_group_key("Bambu Lab", "PLA", name, weight),
                vendor: "Bambu Lab".into(),
                material: "PLA".into(),
                filament_name: name.into(),
                nominal_weight_g: weight,
                price,
                currency: currency.into(),
            });
        }
        db.save_filament_standards(settings).unwrap();
        db
    }

    fn plate() -> BambuPrintPlate {
        BambuPrintPlate {
            file_name: "Sample.gcode.3mf".into(),
            content_sha256: "a".repeat(64),
            plate_index: 1,
            prediction_seconds: None,
            weight_g: 2.51,
            objects: vec![],
            filaments: vec![BambuPrintPlateFilament {
                filament_id: 3,
                material: Some("PLA".into()),
                profile_id: Some("GFA10".into()),
                profile_name: Some("Bambu PLA Tough+ @BBL X1C".into()),
                vendor: Some("Bambu Lab".into()),
                color: Some("#FFFFFF".into()),
                used_g: 2.51,
                used_m: None,
            }],
        }
    }

    #[test]
    fn only_unallocated_local_runs_show_the_verified_archive_estimate() {
        let db = library(&[("PLA Tough+", 1000, 200., "NOK")]);
        db.upsert_printer_with_ams("p", "X1C", "Workshop", 1, 4)
            .unwrap();
        let sample = plate();
        db.set_project_capture(true).unwrap();
        db.archive_project_plate("p", &sample, None).unwrap();
        let evidence = serde_json::json!({
            "execution": {"file":"plate_1.gcode","plate":1,"layers":127},
            "plan": {"sha256":sample.content_sha256,"plate":1,"total_mg":2510,"filament_mg":{"3":2510}},
            "conflict":false,"file_usage_settled":true
        });
        db.connection()
            .execute(
                "INSERT INTO printer_live_usage_sessions
             (id,printer_id,session_key,job_name,started_at,last_seen_at,finished_at,status,success,
              source,total_used_g,plate_usage_source,plate_estimated_mg,plate_evidence_json)
             VALUES ('job','p','1','Sample','2026-12-01 10:00:00','2026-12-01 10:20:00',
                     '2026-12-01 10:20:00','COMPLETED',1,'BAMBU_LIVE',3,'plate',2510,?1)",
                [evidence.to_string()],
            )
            .unwrap();
        let local = || db.recent_local_project_runs("p").unwrap().remove(0);
        let run = local();
        assert_eq!(run.grams, Some(2.51));
        assert!(run.cost.is_none());
        assert_eq!(run.standard_cost.unwrap()["NOK"], 0.502);
        for shared in [
            db.recent_project_runs("p").unwrap().remove(0),
            db.project_run("p", "job").unwrap().unwrap(),
        ] {
            assert!(shared.standard_cost.is_none() && shared.cost.is_none());
            assert!(serde_json::to_value(shared)
                .unwrap()
                .get("standard_cost")
                .is_none());
        }

        // Even an unpriced allocation takes precedence over the profile.
        db.connection().execute(
            "INSERT INTO printer_live_usage_session_spools(id,session_id,spool_id,used_g,plate_added_mg)
             VALUES('part','job','0',3,2510)",
            [],
        ).unwrap();
        let unpriced = local();
        assert!(unpriced.standard_cost.is_none() && unpriced.cost.is_none());
        db.connection().execute_batch(
            "UPDATE filament_spools SET purchase_price=300,purchase_currency='NOK' WHERE id='0';
             UPDATE printer_live_usage_session_spools SET used_g=1,plate_added_mg=1000 WHERE id='part';",
        ).unwrap();
        let partial = local();
        assert!(partial.standard_cost.is_none() && partial.cost.is_none());
    }

    #[test]
    fn prices_only_fully_covered_archives_without_writes() {
        let db = library(&[
            ("PLA Tough+", 1000, 200., "NOK"),
            ("PLA Basic", 500, 15., "EUR"),
        ]);
        db.connection()
            .execute_batch("PRAGMA query_only=ON")
            .unwrap();
        let snapshot = db.get_filament_standards().unwrap();
        let mut sample = plate();
        assert_eq!(standard_cost(&snapshot, &sample).unwrap()["NOK"], 0.502);
        let mut other = sample.filaments[0].clone();
        other.filament_id = 1;
        other.profile_name = Some("Bambu PLA Basic @BBL P1S 0.4 nozzle".into());
        other.used_g = 5.;
        sample.filaments.push(other);
        sample.weight_g = 7.51;
        assert!(
            standard_cost(&snapshot, &sample).is_none(),
            "conflicting profile ID"
        );
        sample.filaments[1].profile_id = Some("GFA00".into());
        let totals = standard_cost(&snapshot, &sample).unwrap();
        assert_eq!(totals["NOK"], 0.502);
        assert_eq!(totals["EUR"], 0.15);
        sample.filaments[1].profile_name = None;
        assert!(
            standard_cost(&snapshot, &sample).is_none(),
            "no partial cost"
        );
    }

    #[test]
    fn missing_ambiguous_or_inconsistent_standards_are_not_estimates() {
        let sample = plate();
        let one = ("PLA Tough+", 1000, 200., "NOK");
        let ambiguous = library(&[one, ("PLA Tough+", 500, 90., "NOK")])
            .get_filament_standards()
            .unwrap();
        assert!(standard_cost(&ambiguous, &sample).is_none());
        let snapshot = library(&[one]).get_filament_standards().unwrap();
        for invalid in [0.0, 2.50, 2.5101, f64::NAN] {
            let mut candidate = sample.clone();
            candidate.weight_g = invalid;
            assert!(standard_cost(&snapshot, &candidate).is_none());
        }
        for field in ["vendor", "material", "profile", "name", "duplicate"] {
            let mut candidate = sample.clone();
            let part = &mut candidate.filaments[0];
            match field {
                "vendor" => part.vendor = Some("Generic".into()),
                "material" => part.material = Some("PETG".into()),
                "profile" => part.profile_id = None,
                "name" => part.profile_name = Some("Bambu PLA Tough @BBL X1C".into()),
                _ => {
                    candidate.weight_g *= 2.;
                    candidate.filaments.push(sample.filaments[0].clone());
                }
            }
            assert!(standard_cost(&snapshot, &candidate).is_none(), "{field}");
        }
    }
}
