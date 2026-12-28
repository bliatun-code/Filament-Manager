# Blocking quality gates

This document is the release contract for Filament Manager's performance,
Host/Client resilience, Client/Companion workflow parity, backup and upgrade,
accessibility, and localization gates. A gate is blocking when a failure makes
`Database Migration Integrity`, `macOS Smoke`, or `Windows Smoke` fail; the
release workflow requires all three checks before publishing artifacts.

The named owner is accountable for the threshold and for reviewing any proposed
exception. Contributors may implement fixes in every area, but a threshold must
not be weakened merely to make a change pass.

| Gate | Named owner | Blocking threshold | Local command | Required CI path |
| --- | --- | --- | --- | --- |
| Performance | `@bliatun-code` (performance gate owner) | The deterministic 10,000-spool, concurrency, timeout, render-window, lazy-loading, and bundle contracts pass with zero failures. Production JavaScript chunks remain within the committed byte budgets in [PERFORMANCE_BASELINE.md](PERFORMANCE_BASELINE.md). | `npm run test:performance:bundle` and `npm run test:performance` | `npm run smoke` on macOS and as part of `npm run verify` on Windows |
| Host/Client resilience | `@bliatun-code` (library-sync gate owner) | The loopback-TCP Rust gate and installed-candidate Host/Client gate pass with zero failures using separate processes and separate synthetic Host and Client databases. They must pair, route writes only to the Host, retain a same-ID Client shadow at 333 g, cache the Host result, fail closed while offline without reading or writing the Client's unrelated local library, recover the same authority after Host restart, renew the session, clear device credentials, and leave the Host at 760 g without mutating the Client shadow. Catalog jobs must recover one committed import and interrupt one unfinished job after restart, with no Client-local import. | `cargo test -p bambu-filament-manager library_sync_resilience_tests -- --nocapture` and `npm run smoke:release:packaged-host-client-e2e -- --executable=... --work-dir=... --log-dir=...` | Rust tests and the installed Host/Client gate in the macOS native and Windows jobs |
| Client/Companion workflow parity | `@bliatun-code` (workflow gate owner) | The five fixed workflows—register, find, load, lend and receive an on-order item—must pass with exact record counts and relationships. Client operations use a real loopback Host process, leave Client-local spool and history rows unchanged and refresh target-scoped caches. Companion uses its rendered browser UI against a temporary synthetic database and verifies persisted SQLite state after reload. | `cargo test -p bambu-filament-manager library_sync_resilience_tests -- --nocapture` and `npm run qa:visual:companion:data-e2e -- --startup-timeout-ms 120000` | Rust tests on macOS and Windows, plus the data-backed Companion gate in the macOS native job, which launches a prebuilt app with the visual-QA identifier and embedded UI and times its HTTP readiness |
| Backup and database upgrade | `@bliatun-code` (data and release gate owner) | Backup validation and restore tests pass with zero failures; SQLite `quick_check` is `ok`, `foreign_key_check` is empty, unsupported future schemas are rejected before mutation, and device-local credentials never enter portable backups. The historical upgrade smoke must reach the current schema on two consecutive launches without changing protected business data. The installed macOS and Windows candidates must pass the mutating spool/loan/printer/full-backup E2E across a restart. Published migrations and the schema-0 baseline remain byte-identical to their pinned release. | `cargo test`, `npm run check:database-migrations -- --verify-published-reference`, `npm run smoke:release:database-upgrade -- ...`, and `npm run smoke:release:packaged-desktop-e2e -- ...` | Linux migration integrity, Rust tests, and the required platform database-upgrade or installed-app smoke |
| Accessibility | `@bliatun-code` (accessibility gate owner) | All six data-backed main pages have zero axe violations for WCAG 2.0 A/AA, 2.1 A/AA, and 2.2 AA and emit zero browser errors. The shared modal passes keyboard focus, Escape/focus return, and 200% zoom without page-level horizontal overflow. | `npm run test:a11y:app-modal` and `npm run test:a11y:data-backed` | `npm run smoke` on macOS and as part of `npm run verify` on Windows |
| Localization | `@bliatun-code` (localization gate owner) | Every selectable catalog keeps 100% key and placeholder coverage, zero English catalog-overlay fallback, zero unknown literal keys, at least 95% translation signal, and current fingerprint-bound artifact and runtime QA evidence. A locale described as maintained also needs a named native reviewer and a reviewed fingerprint matching the current English source. | `npm run check:i18n-readiness`, `npm run qa:visual:desktop:matrix`, and `npm run check:contracts` | `npm run smoke` on macOS and as part of `npm run verify` on Windows. Screenshots have their own release gates. |

## Performance authority

The exact production chunk limits, render-window limits, network budgets, and
10,000-spool scenarios live in [PERFORMANCE_BASELINE.md](PERFORMANCE_BASELINE.md)
and their executable tests. Wall-clock probes are advisory because shared CI
runner timings are not stable; deterministic work and bundle limits are the
blocking authority.

Changing a committed performance limit requires all of the following in the
same pull request:

1. before-and-after production bundle or model measurements;
2. an explanation of why the additional startup or navigation work is needed;
3. updated executable tests and documentation; and
4. approval from the named performance gate owner.

## Desktop label exports

Native document tests exercise concurrent saves with identical names, cleanup
after interrupted writes, PDF end markers, PNG chunk integrity and 300 DPI metadata. PNG labels
and PDF sheets are staged in Downloads and published without replacing an
existing file. The saved-label registry tests cover opening the exact exported
file and rejecting changed, missing or relocated files.

## Host/Client resilience authority

Desktop Settings binds role changes, pairing, credential clearing, and the
associated Trusted LAN changes to the reviewed role, library, Host and
generation. Pairing uses the committed successor target for the token
exchange. A role change or A–B–A cycle invalidates earlier work. Device names
and low-stock thresholds use separate compare-and-save commands that return
only the normalized field. A paired Client can rename itself. Only a Host or
standalone library can change the low-stock policy. The Settings browser
regressions and native command tests cover stale completions, duplicate clicks,
explicit repair of a corrupt policy, and writes with an unreadable spool cache.

Native pairing and renewal tests hold back Host replies while local credentials
are cleared or replaced. Duplicate pairing requests must leave the one-use
token untouched. Late replies and validation metadata may only update the
pairing and target generation that started the exchange.

The catalog-job suite checks durable request identity, single-job admission,
lost-response replay, responsive status during fetch, and restart recovery.
It rejects stale authority before import, records interrupted work after
worker loss, and rolls back failed receipt writes. The UI recovers without
reposting. Operational receipts stay out of portable backups. The focused
checks are `cargo test catalog_refresh_jobs` and the UI
`catalog_refresh_jobs.test.ts` suite.

The Client test in
[`library_sync_resilience_tests.rs`](../../src-tauri/src/library_sync_resilience_tests.rs)
starts a separate Host operating-system process on loopback TCP. It exercises
pairing, Host-authoritative writes, live and target-scoped cached reads, explicit
offline failure, recovery, and session renewal through production command
paths. A same-ID row and a sentinel in the Client database catch unintended
reads and writes.

Protected mutations bound connection establishment and give the Host time to
finish without a shared response deadline. Reads retain their own timeout.
Writes with uncertain outcomes are never replayed. Settings preserves last-good
catalog rows for the same Host and discards them when the target changes.
An app-level lock pauses the catalog poll and blocks authority changes and
duplicate refreshes throughout a mutation, including across Settings navigation.

Routine Trusted-LAN restarts and rebinds must drain accepted requests before
starting the replacement listener. The lifecycle regression gate holds an
authenticated POST open over real loopback TCP beyond the three-second app-exit
grace period, requires restart to remain pending, then verifies a successful
response and exactly one persisted weight/history mutation. Separate tests
require bounded app shutdown both directly and while a restart owns the
reconciliation gate, and cancellation must not detach the owned server task.
The native advertisement keeps its five-second app-exit grace period; routine
teardown waits for completion. These tests run with the platform Rust suites.
The focused command is `cargo test -p bambu-filament-manager companion_server_lifecycle_tests`.
They do not establish cancellation of accepted connection tasks or already
running blocking work; actual process exit remains the final shutdown bound.

A second scenario uses the same real transport boundary to register exactly one
Host spool, find it from Host data, assign it to the requested slot without
changing a sentinel assignment, create exactly one outbound loan and receive a
multi-spool on-order item. It verifies weights, statuses, counts and the
target-scoped spool, printer, loan and wishlist caches after the corresponding
production Client command paths. After a loan, the offline inventory must reflect
the affected roll while retaining the timestamp of its last complete capture.
A full inventory read that overlaps an acknowledged loan must preserve the change.
If another full read has already incorporated and cleared the loan changes, the
older read retries from page zero once. A disconnect or a second such collision
must leave the committed offline copy intact.
The Client-local spool and history snapshot
must remain row-for-row identical.

Host health and library snapshots read only the public library identity fields.
The snapshot counts printers and active outbound loans within the same SQLite
read transaction as inventory. Paired Clients order successful summary reads by
request. An overlapping Dashboard read updates its own projection independently
of ordinary summaries. Settings compares the displayed request number with the
latest saved request after opening, refreshing or checking the Host. It reads
the saved summary only when needed. Unversioned summaries use Host timestamps.
Tests complete requests out of order with equal Host
timestamps and exercise the fallback for older Hosts. API tests cover legacy loan directions, returned
loans, deleted spools and unreadable fields outside the response.

Stock and Purchases keep the Host's total alongside the visited purchase rows.
Offline pagination and search cover saved rows, while the tab badge uses the
captured total. Older snapshots fall back to their saved row count until a
successful Host refresh supplies the total.

Paired printer overview reads share one publication order across page loads,
post-write refreshes and printer onboarding confirmation. Native tests delay a
reply while a later request starts, publishes, or the pairing switches A–B–A,
then check the returned rows and the offline printer list.

The [packaged multiprocess runner](../../scripts/run-packaged-host-client-e2e.mjs)
launches the installed candidate as isolated Host and Client processes. It
checks offline failure, same-Host restart and session renewal, credential
cleanup, and exact persisted history (three Host rows and one Client row),
with no plaintext authentication metadata. It also replays a completed Bambu
import, rejects a competing refresh, and
verifies that an unfinished eSUN job becomes interrupted after both processes
restart. Windows uses a private WebView2 profile per phase. This proves
native process lifecycle and loopback authority routing. Stable `.local`/mDNS
discovery, route pinning, and HTTPS/TLS identity require separate coverage.

The pairing URL, databases and coordination files stay in an owner-only
directory. Delete it only after all candidate processes are confirmed stopped,
credential cleanup succeeds against the same private database and OS credential
scope, and the run-bound summary is durable. Platform wrappers use exact
executable paths to identify processes. Enumeration or cleanup failure
retains the private staging area locally. Upload only the sanitized summary
and redacted logs.

The harness retries initial Host startup only for a classified port conflict.
A restarted Host must recover on the original paired port.

### Kontrollrom media

Run the focused native and browser checks from the repository root when
changing the Dashboard's model or camera path.

```bash
cargo test -p bambu-filament-manager printer_media_commands::tests
cargo test -p bambu-filament-manager bambu_live::rtsps
cargo test -p bambu-filament-manager bambu_live::plate_preview::tests
cargo test -p bambu-filament-manager -- companion_http throttled rate_limit
node --import tsx --test ui/src/lib/camera_feed.test.ts ui/src/lib/host_rate_limit.test.ts ui/src/lib/dashboard_host_connection.test.ts ui/src/lib/dashboard_data_source.test.ts
node --import tsx --test ui/src/components/dashboard_printer_overview_lifecycle.test.ts
```

The native tests cover Host authentication, library generation, printer binding,
TLS trust and opt-in. Plate tests exercise reused archive names, restarted
sessions and cancellations. A Windows regression check caps the Rust future
returned by both the desktop media command and the Host handler at 16 KiB.
Tauri and Tokio can hold several copies during dispatch. The original large
future exhausted the Windows GUI thread's 1 MiB stack before the image read
started. The media fetch is boxed and the FTPS read buffer is heap-allocated.

The browser test disconnects a paired Client while a camera frame is pending.
It checks that polling stops, Camera resumes at 10 seconds for the same target,
and a late frame from before the outage cannot replace the fresh frame. A new
Host, library, generation, printer, model or binding starts with Model.
The same suite covers plate retries, sparse MQTT updates and keyframe recovery
after a camera rate limit. The native budget test advances one simulated hour
with two busy Dashboards, project polling and two live feeds on one peer.

The RTSPS tests use a loopback TLS endpoint and synthetic H.264 pictures.
They check printer identity, Digest authentication, interleaved transport,
fragmentation, playback, permission changes and bounded sharing. The P3C
fixture sends an RTCP report before the PLAY reply. Test video fragments
on both sides of that reply and reject early video if the response fails
authentication, sequence or session checks. On Chromium
with H.264 support the dashboard tests compare canvas pixels before and after
a moving test pattern and exercise the expanded and manual views.

For hardware acceptance, enable **LAN Only Liveview** on the printer and
**Model and camera** in Bambu Live. Open the same camera on a Host and paired
Client. Confirm motion through at least two minutes of Live playback with
normal library updates, switch between printers and test manual refresh.
Hide the windows and check that reads stop. Also check a JPEG model and
verify that print-file previews work independently of the camera setting
on the printer. Keep private footage and credentials out of test artifacts.

### Integrated AMS and PrintTools

Run `cargo test -p bambu-filament-manager rack_tests` for the P3C and H3C
MQTT fixtures. Check that both desktop and Companion show five loaded
positions in a seven-slot rack when the last two report placeholder data
and have no tools. Confirm that an opaque black roll and an untagged TPU
profile still count. A placeholder must preserve manual assignments,
RFID, remaining weight and history.

Check that a mounted tool keeps its home slot, that incomplete reports
leave other tools alone and that an ambient zone takes precedence over
a two-slot dryer in the AMS summary. Compare the humidity percentage
with `humidity_raw` and the fallback level with `humidity`.

## Fixed workflow parity authority

The automated workflow gates protect data integrity and routing for the same
five tasks defined in [USABILITY_TEST_PROTOCOL.md](USABILITY_TEST_PROTOCOL.md).
They complement the moderated usability study; they do not prove the 90%
unassisted-completion or 30% timing thresholds.

For Client, the Rust real-TCP scenario proves the authoritative Host boundary,
while UI routing and the shared inventory search model remain covered by their
TypeScript behavior tests. `ActiveLibraryGateway` is extended only when a
behavior test finds an uncovered authority decision; passing Host-specific
production command paths are not moved merely to make the abstraction larger.

For Companion, `scripts/run-companion-data-e2e.mjs` drives the rendered web UI
against a generated, sanitized fixture and temporary migrated database copies.
It registers and reloads a spool, finds and opens the correct row, loads that
spool into a printer slot, lends and returns it, receives an on-order item and
then checks both visible state and persisted database relationships. Loading
and clearing each use one atomic slot operation without a measured weight.
The printer’s **Update weight** action targets the loaded roll. The gate checks
that the measured balance survives clearing, the other slots keep their rolls
and these operations create zero print jobs and zero grams of print usage.
Rust behavior tests force a late database failure and require assignment,
location, weight, usage and history to roll back together.
Overview-controller tests additionally require successful optional
datasets to commit while a failed optional dataset retains its last valid value;
inventory remains the required authoritative dataset. Real user libraries are
never opened or modified by this gate.

## Backup and upgrade authority

The Rust backup suite is the authority for validation, atomic restore,
credential exclusion, supported-schema handling, and rollback behavior. The
release-upgrade smoke adds process-level evidence: it starts the application
twice against a sanitized historical database, verifies migration to the
current schema, and compares row identities and preserved values before and
after both launches.

Desktop inventory CSV/JSON, loan CSV and full-backup exports check the local
library identity, role and generation before reading and before returning the
file. Client loan exports check the saved Host target before download. Leaving
the loan workspace discards a pending download. Native and browser tests cover
these boundaries, including a local–Client–local cycle.

Paired loan-history CSV uses the protected Host export when supported. A
current Host returns all matching loans from one database snapshot. Older Hosts
and cached history export the rows available in the All view as a snapshot CSV.
When the active-loan read fails, live history supplies current details for its
own rows and the active cache supplies older loans outside that page.
Concurrent reads publish the active list and the standard history page independently.
A late reply returns the committed rows and capture time. Custom history limits
return a live page without replacing the shared offline history. Tests cover
empty and 10,000-row histories, both directions, and stale replies.

Settings full-backup export serializes portable rows from one SQLite snapshot
and runs restore preflight on the exact JSON before offering a download. A
paired Client checks the reviewed Host, library ID and target generation. A
late export must not download a file or publish validation in a new view,
including after an A–B–A switch. The Host wire response remains compatible
with earlier desktop clients.

`cargo test -p bambu-filament-manager automatic_backup` exercises the
existing schedule format, missing drives, rotation, paired loopback access,
permission revocation, invalid CSRF, tampered copies, stale targets and
ambiguous write responses. The browser test in
`ui/src/pages/settings_backup_manager.browser.test.ts` checks both desktop
roles, Dashboard navigation, limited access, history, downloads and the
offline summary. Use synthetic folders and separate test libraries.

Desktop file import captures the destination library ID and target generation
at selection. Native preflight identifies a merge or a full restore. Both
import commands check the reviewed target before preparation and again under
the authority lock before changing data or credentials. Restore and app reset
advance the installation's target generation in the replacement transaction,
including when a backup restores the same library ID. The packaged restore
test checks that it advances once and survives restart.

Catalog repair and app reset require confirmation in the same local library
generation. The native commands check that generation and the Host or
standalone role under the mutation lock. A delayed result cannot update a
replacement view. Role checks, printer polls and catalog job identity checks
use compact status so an unreadable offline spool cache does not block them.

Both desktop restore commands prepare the portable backup against an isolated
database with the current structural migrations. Preparation runs the same row
replacement, legacy repairs, price-lock backfill and integrity checks as the
destination transaction. Only a prepared backup enters the recovery-snapshot
and credential-cleanup workflow. A versioned export includes every portable
format table, including empty ones. An unversioned v1 export may omit the
three historical printer Live tables. Portable rows require a nonempty text
identity (`key` for settings, `id` elsewhere).

A fixture used in CI must be synthetic or explicitly sanitized, content-locked,
and owner-only on disk. A structural migration fixture must use an older schema
than the current application. A pinned previous-release fixture may use the
same schema when its stated purpose is packaged installer compatibility and
data-preservation verification rather than exercising a schema transition. Raw
user databases, credentials, printer addresses, pairing state, and other private
values must never become CI artifacts.

The append-only manifest and procedure are documented in
[DATABASE_MIGRATIONS.md](DATABASE_MIGRATIONS.md). The dedicated integrity job
compares published migration SQL, the frozen schema baseline, and its legacy
normalization source set to the pinned release before exercising clean and
historical database paths through the Rust runner.

The packaged desktop E2E starts the executable installed from the candidate
package twice against one synthetic, isolated database. Through the application's
normal Tauri command layer it creates a spool, updates its weight, lends and
returns it, creates a printer and assigns the spool to an AMS slot without
weighing it. It corrects the loaded roll’s weight upwards and downwards,
repeats the final measurement, and checks that printer usage stays at zero.
After restart it verifies the persisted balance and a complete portable backup.
The harness is available only when its exact environment gate, private work directory,
run-specific marker, and database path all agree. Unix artifacts use owner-only
`0700`/`0600` modes; Windows smoke parents use protected current-user ACLs. The
database is removed after the run and is never uploaded with the private smoke
logs.

With `catalog-ams-registration-v1`, AMS catalog registration commits the new
spool, RFID, slot assignment and retry receipt in one inventory transaction.
A repeated request returns the original spool even if the slot is now occupied.
The `ams_registration` Rust tests cover rollback and loss of the HTTP response
after commit. Printer interaction tests cover repeated clicks and Host changes.
For existing spools, `existing-spool-ams-rfid-v1` checks the reviewed slot,
observed tag and spool's previous RFID inside the same transaction as the
history, optional assignment and retry receipt. Manual confirmation of an
assigned spool only changes RFID. The `existing_rfid` Rust tests cover
stale reviews, rollback, and a lost HTTP reply.
Older Hosts use the guarded multi-step flow. After an uncertain write, the
operator checks inventory before explicitly starting another registration.

The same installed executable also creates a two-roll borrowed catalog batch
with repeated master IDs. The second launch reuses the saved request and must
return exactly the original ordered receipt. Independent SQLite checks require
unchanged rolls, loans, history, revisions, and the local batch journal across
that replay. Portable backups include the rolls and loans and omit the journal.
The paired Host/Client gate replays its batch after Host restart and session
renewal, proves unchanged batch rows and revisions, and requires zero batch
spools, loans, or receipts in the Client's unrelated local database.

Current-schema checks verify the `catalog_spool_batches` structure and its
constraints. The CI baseline starts at schema 1. The pinned v0.28.0
(schema 5) and v0.30.0 (schema 7) fixtures must reach the
[current schema](../../src/backend/database_schema.rs).
Newly migrated batch journals must be empty, and existing journals must retain
their protected receipts across both launches. The Windows summary must
explicitly report successful local and Host batch replays. See the
[release fixture guide](RELEASE_UPGRADE_FIXTURES.md) for preparation and
validation.

## Accessibility authority

The data-backed browser gate runs axe against Dashboard, Inventory, Loans,
Printers, Statistics, and Settings with realistic synthetic data. Its threshold
is zero violations, not a severity-filtered allowance. The focused modal gate
covers behavior that a static scan cannot prove: initial focus, wrapped tab
order, Escape, focus restoration, scroll reachability, and layout at 200% zoom.

`npm run test:desktop-csp` opens the same six pages from the built UI under the
content policy in `src-tauri/tauri.conf.json`. It fails when the policy blocks
something the app needs, and when an injected script or remote image is let
through. The Vite dev server does not apply the policy, so rebuild the UI first.

`npm run test:loans:dialogs` also exercises the real loan dialogs with synthetic
native responses: failed and late loads, fresh candidates on reopen, inline
errors in both return directions, retained drafts, whole-gram validation,
single submission, blocked dismissal while saving, and refresh failure after a
successful write. Paired lending, returns and inbound hand-backs carry the Host,
library ID and target generation reviewed by the dialog. The loopback tests
(`cargo test loan_dialogs_`) require zero writes after an A–B–A switch and
one write per confirmation on an unchanged Host. The browser gate also checks
that a newly opened dialog can submit after a stale confirmation is rejected.
The Loans workspace cases verify tab counts, offline rows, opening a specific
roll and A–B–A during a read. Opening, lending and returning require zero
full inventory or filament-standard reads on current Hosts. On a paired Client,
active loans and history each return rows and their persisted timestamp in one
desktop call. Only a failed list reads its offline copy. Loopback tests cover
a disconnect after refresh and a Host switch while either list is in flight.
Dashboard and the inventory, printer, settings and statistics workspaces pass
the pairing generation into their printer, catalog, purchase and loan reads.
A loopback regression cycles A–B–A before dispatch and checks that the old
workspace sends no HTTP request, including the initial health check.

The desktop and Companion screenshot gates accept `auto`, `light`, `dark`,
`dark-deep`, and `blue`. A theme-model or palette change must exercise a
representative desktop and Companion capture for every affected theme, verify
the resolved light/dark contrast contract, and retain the fixture's exact
filament, material, and status swatches. A decorative accent is never allowed
to redefine data colors merely to make a themed capture look consistent.

An accessibility exception requires a standards-based reason, a removal date,
and approval from the named gate owner.

## Localization authority

[LOCALIZATION.md](LOCALIZATION.md) defines publication, fingerprint expiration,
native review, and string-freeze rules. A selectable catalog requires passed
artifact and runtime QA for the current fingerprints in `releaseQaAudits`.
The per-locale desktop matrix and representative Companion screenshots remain
separate release checks. Native-language review is required for maintained
status.

## Wiring and change control

`npm run verify` includes the production UI build, UI lint, Companion and script
tests, both browser accessibility gates, loan-dialog regressions, the complete UI suite, deterministic
performance checks, localization contracts, the real-TCP Host/Client resilience
gate within the Rust suite, formatting, and Clippy in development and release
profiles. The Windows job executes this command. On macOS, the UI job runs
`npm run smoke` and the WebKit check while the native job builds the production
UI, runs `npm run test:rust`, and exercises the data-backed Companion workflow
with a generated fixture. The required `macOS Smoke` check succeeds only
after both jobs succeed. The required `Windows Smoke` check likewise succeeds
only after `Database Migration Integrity` and the Windows job succeed, so a
failed migration check cannot leave it skipped. Release publication waits up to
90 minutes for `Database Migration Integrity`, `macOS Smoke`, and
`Windows Smoke` in the `ci.yml` push run on `main` for the tagged commit. It polls
every minute while the run or a required job is pending or missing. A failed, cancelled, or skipped
required job, an incomplete set of checks in a finished run, or a timeout
stops publication before a draft is created. The platform smoke jobs also
invoke the installed Host-Client gate through `--packaged-host-client-e2e` on macOS and
`-RunPackagedHostClientE2E` on Windows. Windows retains the explicit
`UnsignedRequired` Authenticode policy until signing work is resumed.

The executable contract in `scripts/quality-gates-contract.test.mjs` checks
that `npm run smoke` retains every required command, both platforms run the
UI and native checks, publication requires the migration and platform checks,
and the documentation retains the ownership and core thresholds.
