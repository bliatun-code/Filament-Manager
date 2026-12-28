# Database migrations

Database schema history is append-only. A released migration file must never be
edited, deleted, renamed, reused, or renumbered. Fixes are made in a new
migration.

## Current layout

- `src/database/schema.sql` is the published structural baseline used while a
  schema-0 database is normalized to baseline schema 1. Its hash is locked too;
  new structural changes belong in migrations rather than in the baseline.
- The schema-0 entrypoint and its five `database_*_schema.rs` helper files are
  the rest of that same frozen baseline. The manifest locks the exact
  `apply_structural_baseline` function, every helper file, and the complete set
  of `ensure_*` calls. Originally frozen at v0.28.0, these unchanged sources
  are now checked against the pinned v0.57.0 release. This prevents clean
  installs from gaining unversioned DDL that versioned upgrades would skip.
- `001_init.sql` and `002_sync_queue.sql` reconstruct old databases that were
  released before `PRAGMA user_version` was authoritative. They remain locked
  historical fixtures; they are not replayed as schema versions 1 and 2.
- `STRUCTURAL_MIGRATIONS` in
  `src/backend/database_schema_setup.rs` is the authoritative runtime order for
  versioned transitions. It currently contains `003` (schema 1 to 2), `004`
  (schema 2 to 3), `005` (schema 3 to 4), `006` (schema 4 to 5), `007`
  (schema 5 to 6, durable local catalog refresh jobs), `008`
  (schema 6 to 7, durable catalog spool batch receipts), `009`
  (schema 7 to 8, durable wishlist receipt requests), `010` (schema 8 to 9,
  per-printer trust versions), `011` (schema 9 to 10, last observed AMS
  feeder and retained runout assignments), `012` (schema 10 to 11,
  job-scoped plate estimates and spool allocations), `013` (schema 11 to
  12, correctable metadata-based slot assignments), `014` (schema 12 to
  13, a signed milligram remainder per spool for plate usage rounding),
  `015` (schema 13 to 14, automatic project capture and plate archive),
  `016` (schema 14 to 15, shared project library and revisions), `017`
  (schema 15 to 16, verified G-code metadata for project usage recovery),
  `018` (schema 16 to 17, original 3MF files beside the database), and `019`
  (schema 17 to 18, read-only access per paired device).
  Existing spools start with zero remainder and retain their recorded weights.
- `src/database/migrations/manifest.json` records every numbered SQL file, its
  role and SHA-256. Entries through `publishedThroughSequence` are checked
  against the pinned release tag and commit as well as the working tree.

The runtime applies the baseline and every pending versioned migration in one
transaction. It writes `user_version` after each successful step and rolls the
entire structural change back if any step fails. Catalog seeding remains a
separate recurring data-maintenance operation after structural migration
succeeds; catalog data and swatch backfills are deliberately outside the
structural source lock.

To withdraw a bundled filament, move its vendor, material, name and color from
`entries` to `retired` in `src/data/seed_filament_catalog.json`. Startup then
removes that row from existing libraries, unless a roll or a purchase uses it
or the user edited or created it. A vendor lookup does not add a retired row
again. Never empty `retired`: older libraries still need it.

In version 0.60.0 and earlier, filling in missing colors in Settings marked rows
as edited. Add the `product_url` and `default_weight` the lookup gave such a
row, and startup removes the marked row too while both are unchanged and nothing
uses it.

## Append the next migration

Read the last sequence and `currentSchemaVersion` from the
[migration manifest](../../src/database/migrations/manifest.json). The two
counters advance separately. With sequence `019` and schema version 18, the
next migration would follow these steps.

1. Add `src/database/migrations/020_short_description.sql`. Use the next
   sequence exactly once. Leave `BEGIN`, `COMMIT` and `PRAGMA user_version`
   to the Rust runner.
2. Append one `StructuralMigration` row with `from_version: 18` and
   `to_version: 19`. Never insert or reorder rows in the existing sequence.
3. Do not edit `src/database/schema.sql` or add new structural DDL to the legacy
   normalization helpers. A clean database reaches the current structure by
   applying the frozen baseline and the same migration sequence as an upgrade.
4. Append the matching manifest entry, set `currentSchemaVersion` to 19, and
   record the lowercase SHA-256 of the exact SQL bytes. Leave
   `publishedThroughSequence` and `publishedReference` unchanged while the
   migration is unreleased.
5. Add or extend Rust behavior tests for both a clean database and every
   supported starting version. Verify preserved user data, foreign keys,
   `quick_check`, the final `user_version`, and a second idempotent startup.
6. Run:

   ```bash
   npm run check:database-migrations
   node --test ./scripts/check-database-migrations.test.mjs
   cargo test --locked --lib database_schema_setup::tests
   npm run check:database-migrations -- --verify-published-reference
   ```

The local manifest check allows a correctly appended migration beyond the
published boundary, but rejects gaps, duplicate numbers, non-contiguous schema
versions, unlisted SQL files, and hash drift.

## Advance the published boundary

The published boundary is v0.57.0, through sequence `017` and schema 16.
The packaged upgrade fixture remains pinned to v0.28.0 and schema 5 so that
it continues to exercise a historical migration rather than a current-schema
restart.

For additional database copies, follow the [release fixture preparation
contract](RELEASE_UPGRADE_FIXTURES.md). Current-schema fixtures also sanitize
catalog-job operational identities and diagnostics before value snapshots.

After the GitHub release containing the new migration has been published and
verified, advance the boundary as follows. Pushing the release tag alone is
insufficient.

1. Set `publishedReference.ref` and `publishedReference.commit` to that exact
   release tag and its full resolved commit SHA, not the annotated tag object.
2. Advance `publishedThroughSequence` to the last migration present in that
   release. Never reduce it.
3. Run the strict published-reference check with full Git history available.

CI checks out full history for `Database Migration Integrity`, compares every
published SQL blob plus the frozen schema-0 entrypoint and helper source set to
the pinned release, exercises clean and historical database paths through the
real Rust migration runner, and makes that check a required release-publishing
condition.
