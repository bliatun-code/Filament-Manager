//! Device-scoped Studio metadata. Like the pairing itself, these snapshots
//! are local to the Host and outside the portable settings allowlist.
use super::{
    database_core::FilamentDatabase,
    database_ids::new_id,
    database_result::{InventoryError, InventoryResult},
    database_settings::{delete_setting, set_setting},
    database_trusted_lan_models::TRUSTED_LAN_DEVICE_MAX_AGE_SECONDS,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const PREFIX: &str = "trusted_lan_studio_profiles:";
const MAX_SOURCES: usize = 32;
pub const MAX_SNAPSHOT_BYTES: usize = 60 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct StudioFilamentProfile {
    pub name: String,
    pub vendor: String,
    pub material: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct StudioProfileEntry {
    pub id: String,
    // An ambiguous ID blocks inference. Never pick one of its definitions.
    pub profile: Option<StudioFilamentProfile>,
}

#[derive(Serialize, Deserialize)]
pub struct StudioProfileSource {
    #[serde(skip)]
    pub device: String,
    pub revision: String,
    pub entries: Vec<StudioProfileEntry>,
}

pub fn custom_id(id: &str) -> bool {
    id.strip_prefix('P').is_some_and(|suffix| {
        (1..=63).contains(&suffix.len())
            && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
            && suffix.bytes().any(|b| b != b'0')
    })
}

fn conflict() -> InventoryError {
    InventoryError::InvalidOperation {
        code: "studio_profiles.conflict",
        message: "The paired device or its shared profiles changed.".into(),
    }
}

fn active_age() -> String {
    format!("-{TRUSTED_LAN_DEVICE_MAX_AGE_SECONDS} seconds")
}

pub(super) fn clear_sources(conn: &Connection) -> InventoryResult<()> {
    conn.execute(
        "DELETE FROM settings WHERE key GLOB ?1",
        [format!("{PREFIX}*")],
    )?;
    Ok(())
}

pub(super) fn clear_device(conn: &Connection, device: &str) -> InventoryResult<()> {
    delete_setting(conn, &format!("{PREFIX}{device}"))
}

impl FilamentDatabase {
    pub fn studio_profile_sources(&self) -> InventoryResult<Vec<StudioProfileSource>> {
        let mut stmt = self.connection().prepare(
            "SELECT d.id, s.value FROM settings s
             JOIN trusted_lan_paired_browsers d ON d.id=substr(s.key, length(?1)+1)
             WHERE s.key GLOB ?2 AND d.revoked_at IS NULL
               AND datetime(coalesce(d.last_seen_at,d.paired_at)) > datetime('now',?3)
               AND (SELECT value FROM settings WHERE key='library_sync_mode')='HOST'
             ORDER BY d.id LIMIT ?4",
        )?;
        let mut rows = stmt.query(params![
            PREFIX,
            format!("{PREFIX}*"),
            active_age(),
            MAX_SOURCES as i64 + 1
        ])?;
        let mut sources = Vec::new();
        while let Some(row) = rows.next()? {
            if sources.len() == MAX_SOURCES {
                return Err(conflict());
            }
            let mut source: StudioProfileSource =
                serde_json::from_str(&row.get::<_, String>(1)?)
                    .map_err(|_| InventoryError::Db("Invalid shared Studio profiles".into()))?;
            source.device = row.get(0)?;
            sources.push(source);
        }
        Ok(sources)
    }

    /// Replace only the authenticated sender's contribution. Keep the revision
    /// after withdrawal so a delayed publish cannot undo it.
    pub fn replace_studio_profiles(
        &self,
        library: &str,
        device: &str,
        expected: Option<&str>,
        entries: Vec<StudioProfileEntry>,
    ) -> InventoryResult<Vec<StudioProfileSource>> {
        let mut ids = HashSet::new();
        let bad_label = |s: &String| {
            s.is_empty() || s.trim() != s || s.len() > 200 || s.chars().any(char::is_control)
        };
        if entries.len() > 1024
            || entries.iter().any(|entry| {
                !custom_id(&entry.id)
                    || !ids.insert(&entry.id)
                    || entry.profile.as_ref().is_some_and(|p| {
                        [&p.name, &p.vendor, &p.material].into_iter().any(bad_label)
                    })
            })
        {
            return Err(conflict());
        }
        let source = StudioProfileSource {
            device: device.into(),
            revision: new_id(),
            entries,
        };
        let value = serde_json::to_string(&source).map_err(|_| conflict())?;
        if value.len() > MAX_SNAPSHOT_BYTES {
            return Err(conflict());
        }
        self.with_inventory_transaction(|conn| {
            let identity = self.library_sync_identity()?;
            let active: bool = conn.query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM trusted_lan_paired_browsers WHERE id=?1
                    AND revoked_at IS NULL
                    AND datetime(coalesce(last_seen_at,paired_at)) > datetime('now',?2)
                 )",
                params![device, active_age()],
                |row| row.get(0),
            )?;
            if !active || identity.mode != "HOST" || identity.library_id != library {
                return Err(conflict());
            }
            let sources = self.studio_profile_sources()?;
            let previous = sources.iter().find(|s| s.device == device);
            let cannot_create = source.entries.is_empty() || sources.len() == MAX_SOURCES;
            if expected != previous.map(|s| s.revision.as_str())
                || (previous.is_none() && cannot_create)
            {
                return Err(conflict());
            }
            set_setting(conn, &format!("{PREFIX}{device}"), &value)?;
            self.studio_profile_sources()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host() -> FilamentDatabase {
        let db = FilamentDatabase::open(":memory:").unwrap();
        db.apply_schema().unwrap();
        let mut settings = db.get_library_sync_settings().unwrap();
        settings.library_id = "home".into();
        settings.mode = "HOST".into();
        db.save_library_sync_settings(&settings).unwrap();
        db
    }

    fn pair(db: &FilamentDatabase, hash: &str) -> String {
        db.create_trusted_lan_paired_browser(None, hash, None)
            .unwrap()
            .id
    }

    fn profiles() -> Vec<StudioProfileEntry> {
        vec![StudioProfileEntry {
            id: "Pa012abc".into(),
            profile: Some(StudioFilamentProfile {
                name: "Private PETG HS".into(),
                vendor: "Test".into(),
                material: "PETG".into(),
            }),
        }]
    }

    #[test]
    fn snapshots_require_a_current_pairing_and_revision_and_do_not_travel_in_backups() {
        let db = host();
        let a = pair(&db, "one");
        let b = pair(&db, "two");
        assert!(db
            .replace_studio_profiles("other", &a, None, profiles())
            .is_err());
        assert!(db
            .replace_studio_profiles("home", "unknown", None, profiles())
            .is_err());
        let first = db
            .replace_studio_profiles("home", &a, None, profiles())
            .unwrap();
        let revision = &first[0].revision;
        assert!(db
            .replace_studio_profiles("home", &b, Some(revision), profiles())
            .is_err());
        assert_eq!(
            db.replace_studio_profiles("home", &b, None, profiles())
                .unwrap()
                .len(),
            2
        );
        assert!(db
            .replace_studio_profiles("home", &a, None, profiles())
            .is_err());
        let backup = db.export_full_backup_json().unwrap();
        assert!(!backup.contains(PREFIX) && !backup.contains("Private PETG HS"));
        let sources = db
            .replace_studio_profiles("home", &a, Some(revision), vec![])
            .unwrap();
        assert!(sources
            .iter()
            .find(|s| s.device == a)
            .unwrap()
            .entries
            .is_empty());
        assert_eq!(
            sources.iter().find(|s| s.device == b).unwrap().entries,
            profiles()
        );
        assert!(db
            .replace_studio_profiles("home", &a, Some(revision), profiles())
            .is_err());
        db.revoke_trusted_lan_paired_browser(&b).unwrap();
        assert!(db.get_setting(&format!("{PREFIX}{b}")).unwrap().is_none());
        assert!(db
            .replace_studio_profiles("home", &b, None, profiles())
            .is_err());
        db.revoke_all_trusted_lan_paired_browsers().unwrap();
        assert!(db.studio_profile_sources().unwrap().is_empty());
        assert!(db.get_setting(&format!("{PREFIX}{a}")).unwrap().is_none());
    }

    #[test]
    fn expiry_and_library_changes_cannot_reactivate_shared_profiles() {
        let db = host();
        let a = pair(&db, "one");
        db.replace_studio_profiles("home", &a, None, profiles())
            .unwrap();
        db.connection()
            .execute(
                "UPDATE trusted_lan_paired_browsers SET last_seen_at=datetime('now','-366 days')",
                [],
            )
            .unwrap();
        assert!(db.studio_profile_sources().unwrap().is_empty());
        assert!(db
            .replace_studio_profiles("home", &a, None, profiles())
            .is_err());
        let b = pair(&db, "two");
        db.replace_studio_profiles("home", &b, None, profiles())
            .unwrap();
        let mut settings = db.get_library_sync_settings().unwrap();
        settings.library_id = "another".into();
        db.save_library_sync_settings(&settings).unwrap();
        settings.library_id = "home".into();
        db.save_library_sync_settings(&settings).unwrap();
        assert!(db.studio_profile_sources().unwrap().is_empty());
    }

    #[test]
    fn invalid_sources_are_rejected_as_a_whole() {
        let db = host();
        let a = pair(&db, "one");
        for id in ["GFL03", "P00000", "P/foo", "Pa012abc"] {
            let mut entries = profiles();
            entries.push(StudioProfileEntry {
                id: id.into(),
                profile: None,
            });
            assert!(db
                .replace_studio_profiles("home", &a, None, entries)
                .is_err());
        }
        let entries = (1..=1000)
            .map(|i| StudioProfileEntry {
                id: format!("P{i}"),
                profile: profiles().pop().unwrap().profile,
            })
            .collect();
        assert!(db
            .replace_studio_profiles("home", &a, None, entries)
            .is_err());
        assert!(db.studio_profile_sources().unwrap().is_empty());
    }
}
