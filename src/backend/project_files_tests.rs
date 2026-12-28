use super::super::database_backup_projects::checksum;
use super::super::database_core::FilamentDatabase;
use super::super::database_project_library::{ProjectPatch, ProjectRequest, TrashAction};
use super::*;
use serde_json::json;

struct Library {
    root: PathBuf,
}

impl Library {
    fn new() -> Self {
        static SEQUENCE: AtomicU64 = AtomicU64::new(0);
        let nanos = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "fm-project-files-{}-{nanos}-{}",
            std::process::id(),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        Self { root }
    }

    /// Opens it as the app does at startup.
    fn start(&self) -> FilamentDatabase {
        let db = FilamentDatabase::open(self.database()).unwrap();
        db.apply_schema().unwrap();
        db
    }

    fn database(&self) -> PathBuf {
        self.root.join("library.db")
    }

    fn folder(&self) -> PathBuf {
        self.root.join("library-projects")
    }

    fn file(&self, bytes: &[u8]) -> PathBuf {
        self.folder().join(format!("{}.3mf", sha256(bytes)))
    }

    fn unused(&self, bytes: &[u8]) -> PathBuf {
        self.folder()
            .join(UNUSED_FOLDER)
            .join(format!("{}.3mf", sha256(bytes)))
    }
}

impl Drop for Library {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn boat() -> Vec<u8> {
    (0..20_000_u32).flat_map(u32::to_le_bytes).collect()
}

fn document(bytes: &[u8]) -> String {
    format!(
        r#"{{"name":"Boat.3mf","bytes":"{}"}}"#,
        STANDARD.encode(bytes)
    )
}

fn project(bytes: &[u8]) -> ProjectPatch {
    let id = sha256(bytes);
    let model = json!({
        "project": {"digest": id, "filename": "Boat.3mf", "plates": []},
        "saved": 1, "archived": false
    });
    ProjectPatch {
        id,
        model: Some(model.to_string()),
        original: Some(document(bytes)),
        ..Default::default()
    }
}

fn save(db: &FilamentDatabase, patch: ProjectPatch) -> i64 {
    let id = patch.id.clone();
    let reply = db
        .project_library(&ProjectRequest::Save {
            entries: vec![patch],
        })
        .unwrap();
    reply.revisions[&id]
}

fn original(db: &FilamentDatabase, bytes: &[u8]) -> Option<String> {
    let id = sha256(bytes);
    let revision = db
        .connection()
        .query_row(
            "SELECT revision FROM project_library WHERE id=?1",
            [&id],
            |row| row.get(0),
        )
        .unwrap();
    db.project_library(&ProjectRequest::Original { id, revision })
        .unwrap()
        .original
}

fn listed(db: &FilamentDatabase) -> bool {
    db.project_library(&ProjectRequest::Changes { after: 0 })
        .unwrap()
        .rows[0]
        .has_original
}

fn row_size(db: &FilamentDatabase) -> i64 {
    db.connection()
        .query_row(
            "SELECT octet_length(original) FROM project_library WHERE original IS NOT NULL",
            [],
            |row| row.get(0),
        )
        .unwrap()
}

#[test]
fn a_saved_file_is_kept_beside_the_database_and_comes_back_unchanged() {
    let library = Library::new();
    let db = library.start();
    save(&db, project(&boat()));

    assert_eq!(fs::read(library.file(&boat())).unwrap(), boat());
    assert!(row_size(&db) < 300);
    assert!(listed(&db));
    assert_eq!(original(&db, &boat()), Some(document(&boat())));
    assert_eq!(db.library_counts().unwrap().originals, 1);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(library.folder()).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
    }
}

#[test]
fn files_already_in_the_database_move_out_at_startup() {
    let library = Library::new();
    let db = library.start();
    save(&db, project(&boat()));
    // The way earlier versions stored it.
    db.connection()
        .execute(
            "UPDATE project_library SET original=?1",
            [document(&boat())],
        )
        .unwrap();
    fs::remove_dir_all(library.folder()).unwrap();
    let before = checksum(db.connection()).unwrap();
    let revision: i64 = db
        .connection()
        .query_row("SELECT revision FROM project_library", [], |r| r.get(0))
        .unwrap();
    drop(db);
    let size = fs::metadata(library.database()).unwrap().len();

    let db = library.start();

    assert!(row_size(&db) < 300);
    assert_eq!(original(&db, &boat()), Some(document(&boat())));
    assert_eq!(checksum(db.connection()).unwrap(), before);
    assert_eq!(
        db.connection()
            .query_row("SELECT revision FROM project_library", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        revision
    );
    drop(db);
    let smaller = fs::metadata(library.database()).unwrap().len();
    assert!(smaller + 100_000 < size, "{smaller} of {size}");
}

#[test]
fn a_file_that_cannot_be_moved_stays_in_the_database_and_works() {
    let library = Library::new();
    let db = library.start();
    save(&db, project(&boat()));
    db.connection()
        .execute(
            "UPDATE project_library SET original=?1",
            [document(&boat())],
        )
        .unwrap();
    fs::remove_dir_all(library.folder()).unwrap();
    fs::write(library.folder(), "in the way").unwrap();
    drop(db);

    let db = library.start();

    assert!(row_size(&db) > 100_000);
    assert!(listed(&db));
    assert_eq!(original(&db, &boat()), Some(document(&boat())));
}

#[test]
fn a_backup_contains_the_file_and_restores_it_elsewhere() {
    let library = Library::new();
    let db = library.start();
    save(&db, project(&boat()));
    let backup = db.export_full_backup_json().unwrap();
    assert!(backup.contains(&STANDARD.encode(boat())));

    let other = Library::new();
    let restored = other.start();
    restored.import_full_backup_json(&backup).unwrap();

    assert_eq!(fs::read(other.file(&boat())).unwrap(), boat());
    assert!(row_size(&restored) < 300);
    assert_eq!(original(&restored, &boat()), Some(document(&boat())));
    assert_eq!(
        checksum(restored.connection()).unwrap(),
        checksum(db.connection()).unwrap()
    );
}

#[test]
fn a_missing_or_changed_file_is_never_handed_out_and_can_be_added_again() {
    let library = Library::new();
    let db = library.start();
    let mut revision = save(&db, project(&boat()));
    let mut changed = boat();
    changed[0] ^= 1;
    for damage in [Some(changed), None] {
        match damage {
            Some(bytes) => fs::write(library.file(&boat()), bytes).unwrap(),
            None => fs::remove_file(library.file(&boat())).unwrap(),
        }
        assert_eq!(original(&db, &boat()), None);
        // The other data can still be backed up.
        let backup = db.export_full_backup_json().unwrap();
        let counts = db.validate_full_backup_json(&backup).unwrap();
        assert!(counts.project_counts.is_some());

        revision = save(
            &db,
            ProjectPatch {
                expected: revision,
                ..project(&boat())
            },
        );
        assert_eq!(original(&db, &boat()), Some(document(&boat())));
    }
    fs::remove_file(library.file(&boat())).unwrap();
    assert!(!listed(&db));
    assert_eq!(db.library_counts().unwrap().originals, 0);
}

#[test]
fn a_deleted_projects_file_waits_a_month_and_only_our_files_are_removed() {
    let library = Library::new();
    let db = library.start();
    let id = sha256(&boat());
    let mut revision = save(&db, project(&boat()));
    let own_note = library.folder().join("my notes.3mf");
    fs::write(&own_note, "mine").unwrap();
    for trash in [TrashAction::Move, TrashAction::Purge] {
        // A project in Trash can be restored, so its file stays.
        db.apply_schema().unwrap();
        assert!(library.file(&boat()).exists());
        revision = save(
            &db,
            ProjectPatch {
                id: id.clone(),
                expected: revision,
                trash: Some(trash),
                ..Default::default()
            },
        );
    }

    db.apply_schema().unwrap();
    assert!(!library.file(&boat()).exists());
    assert!(library.unused(&boat()).exists());

    let day = Duration::from_secs(24 * 60 * 60);
    let used = used_files(db.connection()).unwrap();
    let clean = |days| tidy(&library.folder(), &used, SystemTime::now() + day * days).unwrap();
    clean(29);
    assert!(library.unused(&boat()).exists());
    clean(31);
    assert!(!library.unused(&boat()).exists());
    assert_eq!(fs::read(own_note).unwrap(), b"mine");
}

#[test]
fn an_older_copy_of_the_database_gets_its_file_back() {
    let library = Library::new();
    let db = library.start();
    save(&db, project(&boat()));
    let row: String = db
        .connection()
        .query_row("SELECT original FROM project_library", [], |r| r.get(0))
        .unwrap();
    db.connection()
        .execute("UPDATE project_library SET original=NULL", [])
        .unwrap();
    db.apply_schema().unwrap();
    assert!(library.unused(&boat()).exists());

    db.connection()
        .execute("UPDATE project_library SET original=?1", [row])
        .unwrap();
    assert_eq!(original(&db, &boat()), Some(document(&boat())));
    db.apply_schema().unwrap();
    assert!(library.file(&boat()).exists() && !library.unused(&boat()).exists());
}

#[test]
fn two_projects_share_one_copy_and_an_interrupted_write_is_cleaned_up() {
    let library = Library::new();
    let db = library.start();
    save(&db, project(&boat()));
    let written = fs::metadata(library.file(&boat()))
        .unwrap()
        .modified()
        .unwrap();
    store(db.connection(), &document(&boat())).unwrap();
    assert_eq!(
        fs::metadata(library.file(&boat()))
            .unwrap()
            .modified()
            .unwrap(),
        written
    );
    let partial = library
        .folder()
        .join(format!("{}.1-0.partial", sha256(&boat())));
    fs::write(&partial, "half").unwrap();
    let used = used_files(db.connection()).unwrap();
    tidy(&library.folder(), &used, SystemTime::now()).unwrap();
    assert!(partial.exists());
    tidy(
        &library.folder(),
        &used,
        SystemTime::now() + KEEP_PARTIAL * 2,
    )
    .unwrap();
    assert!(!partial.exists() && library.file(&boat()).exists());
}
