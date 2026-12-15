-- Revisions are library-wide and monotonic. Deletions remain as small
-- tombstones so an older desktop cannot import a deleted project again.
CREATE TABLE project_library (
    id TEXT PRIMARY KEY NOT NULL,
    revision INTEGER NOT NULL UNIQUE CHECK(revision > 0),
    model TEXT CHECK(json_valid(model) OR model IS NULL),
    preferences TEXT CHECK(json_valid(preferences) OR preferences IS NULL),
    album TEXT CHECK(json_valid(album) OR album IS NULL),
    original TEXT CHECK(json_valid(original) OR original IS NULL),
    deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1))
);
