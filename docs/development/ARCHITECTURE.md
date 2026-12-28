# Architecture

Filament Manager is a Rust workspace with a React desktop UI and a browser
Companion. The boundaries below keep database behavior reusable, platform
startup explicit, and live-printer decisions independently testable.

## Workspace Boundaries

- The workspace-root `filament-manager-core` package owns the platform-neutral
  domain and SQLite backend under `src/backend/`.
- `src-tauri/` depends on that package normally. It owns Tauri commands,
  desktop integration, Companion HTTP/session handling, local-network runtime,
  document export, and printer transport.
- `ui/` owns the React desktop interface and its view models.
- Companion browser assets are built from the Tauri source tree but consume the
  same authenticated application services and core database contract.

The Tauri crate must not include backend files through cross-tree `#[path]`
attributes. Add a backend module to `src/backend/mod.rs` and expose only the
smallest API the adapter needs.

## Presentation Layers

The React desktop UI and the browser Companion remain separate presentation
layers. They share Rust-owned business authority and generated wire contracts,
while their Tauri and same-origin HTTP adapters, navigation, state, and rendering
remain surface-specific. Pure models are shared only when their inputs, outputs,
and behavior are genuinely identical and adapter-free.

A presentation consolidation needs a dedicated Companion entry and a bounded,
measured prototype. It must keep embedded offline assets, same-origin cookies,
CSRF protection, CSP, accessibility and route coverage, without importing Tauri
clients or the complete desktop bundle. Reconsider this boundary when duplicated
workflow logic becomes a recurring delivery problem, rather than migrating on
an estimated maintenance benefit alone.

## Theme Model

Desktop and Companion keep separate, device-local theme preferences because
they are independent presentation surfaces. The selected theme identity is
kept separate from its resolved color scheme. Auto follows the operating system
between Gray Soft and Light Clean. Explicit choices are Gray Soft (`dark`),
Gray Deep (`dark-deep`), Blue Night (`blue`) and Light Clean (`light`). Legacy
`bambu` and `prusa` preferences migrate to Gray Soft. Native icons and contrast
behavior use the resolved light/dark scheme rather than a palette identity.

Theme tokens may style the application shell, navigation, controls, selection,
and focus states. Runtime filament swatches, material colors, status colors,
inventory surfaces derived from them, and their contrast values are data
semantics; they must not inherit or be replaced by decorative theme accents.
New themes therefore need both palette contrast coverage and regression
coverage proving that representative data swatches are unchanged.

## Companion Browser Access

Approved browsers renew a persistent credential automatically while it remains
valid and authorized. The rolling inactivity lifetime and persistent cookie
are 365 days; short sessions last eight hours. Revoked credentials never renew,
and an expired device record or a supplied device name is not identity proof.

Access recovery requires approval in the local Host or Standalone app running
the service. Desktop Clients and other Companion browsers cannot approve;
there is no remote HTTP approval endpoint. Device names and browser hints are
untrusted display text. Approval issues a six-digit code, valid for five minutes
and at most three incorrect attempts. Confirmation also requires the requesting
browser's separate 256-bit secret, delivered in an HttpOnly, SameSite=Strict
cookie scoped to the recovery routes; the code alone never grants access.

Pending requests expire after ten minutes. Requests are bound to the exact
library and listener authority, bounded to 32 entries, deduplicated per requester
and limited to ten creations per minute plus existing HTTP rate limits. Library
rebind, service restart and revoke-all discard requests. Approval cannot reset
an existing code deadline or attempt budget. Confirmation is single-use and
atomic with credential issuance, including concurrent attempts and failures.
Recovery preserves Host/Origin checks, same-origin request headers, no-store
responses and CSRF/session protections; Trusted-LAN HTTP is not encrypted.

The Host can limit a paired device to read-only access. The choice is stored on
the paired device (`read_only`) and read again on every request, so it applies
to sessions that are already open. `require_companion_session` refuses anything
that is not listed in `is_allowed_for_read_only` with `companion.read_only`; a
new endpoint is therefore refused until someone decides that it only reads.
Every answer that requires a session says which access the device has:
`x-fm-read-only: 1` or `0`. The browser Companion uses it to remove what the
device cannot do, and ignores answers without the header, such as the health
check. The rule covers paired desktop Clients too, and it limits changes, not
reading: the device can still export the library.
Pairing again or recovering access keeps the limit, because the browser or the
desktop Client sends its earlier credential along. A Client does that only after
it has verified the address and library ID of the Host. A device that has lost
its credential looks like a new one to the Host.

## Desktop Background Lifecycle

`src-tauri/src/desktop_lifecycle.rs` owns the macOS menu-bar and Windows system-
tray lifecycle. The main window starts hidden and is shown after setup during a
normal launch; the autostart-only `--background` argument deliberately leaves
it hidden. A machine-local preference controls whether a user close request
hides the window or exits the process. Tray **Quit**, the macOS application-menu
**Quit**, and a failed hide always take the real exit path. The webview sends
the selected interface language's Open/Quit labels to the native tray menu (and
the custom macOS application-menu Quit item) after startup and whenever the
locale changes.

The real exit path has three phases: running, stopping, and exit allowed. The
first exit request is prevented while a single coordinator signals the LAN
watcher and Bambu Live observer. The observer cancels each printer’s MQTT
subscription, including pending connections and reconnect delays. The
coordinator joins or aborts its owned async tasks within fixed deadlines. It then shuts down the
Companion HTTP listener and local-service advertisement under the reconciliation
gate before allowing the final process exit. This prevents a network watcher or
late startup reconciliation from rebinding Companion during shutdown. A
blocking address recovery probe already in flight has its own network
timeouts and rechecks cancellation before saving the recovered address.
Native operating-system termination paths such
as macOS Dock Quit, forced quit, logout, shutdown, or process kill can still
bypass asynchronous cleanup; committed SQLite transactions remain durable and
the OS closes process sockets.

Routine Companion restarts and network rebinds stop accepting connections and
wait for accepted requests to complete before starting a replacement listener.
An app-shutdown signal also reaches a restart already holding the reconciliation
gate, switching that drain to the existing bounded exit policy. The draining
server task remains owned and is aborted if its reconciliation is cancelled.
Native advertisement teardown likewise waits during ordinary restart and is
bounded during app exit; a running blocking teardown cannot be cancelled.

Single-instance handling restores and focuses the existing main window. This
prevents a hidden second process from competing for SQLite, the Companion port,
or the stable mDNS name. Companion reconciliation, the LAN watcher, and Bambu
Live observation are Rust-owned process tasks and continue while the webview is
hidden. Frontend client-refresh timers use document visibility and are designed
to pause while the native window is hidden; continuous hidden Client
synchronization would require a separate Rust-owned scheduler.

Background mode is a user-session process, not an operating-system service. It
does not survive sign-out or shutdown and does not run while the machine is
asleep.

## Companion Network Address

On macOS and Windows, a Companion host advertises one stable `.local` address
through mDNS on the selected LAN. Pairing links and QR labels use that stable
address, while the exact current IP address remains available for listener
diagnostics. A DHCP change may update the listener binding without changing the
address shared with users. The canonical library-derived address uses the short
`fm-xxxxxxxx.local` form, and the HTTP root redirects to `/companion` for manual
entry.

Successful service registration alone is not enough to enable stable links.
Before the trusted-LAN runtime marks the name as available, it must resolve the
exact library-derived hostname to the selected private IPv4 address. This
prevents Windows from exposing pairing or QR links after a registration result
that did not produce a usable hostname.

The Windows responder enables only the selected private interface and IPv4
loopback. Loopback is required for reliable same-host Windows name resolution,
while excluding every other adapter prevents an explicit A record from being
announced over an unselected interface on the same subnet.

Stable-name resolution is limited to devices on the same LAN where mDNS traffic is allowed.
Existing IP-based browser and desktop pairings are not rewritten automatically;
they require one new pairing, and labels containing an old IP address must be
reprinted.

Desktop clients reuse pooled, proxy-free HTTP clients. Stable `.local` hosts
resolve through a shared mDNS daemon with one single-flight route slot per
hostname. Each resolved route keeps its own reusable pinned client. Requests
retain the stable URL, host header, TLS name, and origin while their connections
are pinned to a discovered private IPv4 address, so client authentication
remains host-bound without depending on ordinary DNS forwarding for `.local`.

A successfully resolved route remains fresh for five minutes. Periodic
revalidation keeps a last-known-good route through a transient multicast failure
but retries discovery after 30 seconds. If the cached address itself has a
transport failure while discovery is unavailable, only a credential-free health
request may try that exact previous pin again. The route is promoted only after a
ready response reports the exact expected library ID. Authenticated reads and
writes are never transparently replayed onto a newly resolved address after a
transport failure.

The desktop runtime caches a host-matched authenticated session and a zeroizing
copy of its device token after successful renewal. Concurrent failures collapse
to one renewal attempt; credential changes, authorization failures, reset, and
rollback paths still invalidate or restore the complete runtime state under the
credential-mutation gate.

The stable name is a library identity, so only one active Companion host may
publish it at a time. A copied backup on a second host fails closed on name
collision rather than accepting a platform-generated rename. On macOS, DNS-SD
error `-65548` is treated as this name-conflict condition and surfaced as an
actionable Host handoff instead of a generic platform failure.

## Incremental Module Maintenance

Large modules are reduced along existing responsibility boundaries when their
area is otherwise being changed. Line count alone is not a reason for a broad
rewrite, and an extraction must preserve the existing public API and gain
focused behavior or contract coverage.

The current seams are:

- `companion_api.rs` owns Companion sessions, request protection,
  credential-bearing operations, and the remaining workflow mutations;
  protected inventory, catalog, printer, loan, wishlist, QR, and spool-detail
  reads live in `companion_inventory_read_api.rs`, wishlist mutations live in
  `companion_wishlist_write_api.rs`, and read-only health and `/library/*`
  handlers live in `companion_library_api.rs`;
- `inventory_engine.rs` remains the public transaction-oriented domain API,
  while Bambu Live context derivation for printer-slot assignments is isolated
  in `inventory_printer_slot_live.rs`;
- `vendor_lookup.rs` owns vendor lookup orchestration and network behavior,
  including the 4 MiB limit and the deadline on each eSUN response;
  reusable HTML, color, handle, and weight parsing lives in
  `vendor_lookup_parsing.rs`; pure eSUN material-filter and source selection
  policy lives in `vendor_lookup_material_scope.rs`, and deterministic
  known-entry reuse and freshness policy lives in `vendor_lookup_cache.rs`;
- `open_filament_database.rs` downloads and interprets other brands with a size
  limit and a total deadline. `database_catalog_brands.rs` compares a brand with
  the library and only inserts rows it is missing;
- `inventory_bambu_batch_modal.tsx` owns camera/image state, effects, timers,
  and modal composition; the state-free batch review surface lives in
  `inventory_bambu_batch_review_panel.tsx`, while pure labels, previews,
  messages, and shared presentation classes live in
  `inventory_bambu_batch_modal_model.ts`;
- Companion `app.css` contains the shared foundation and reusable components,
  while `workspace.css` contains the application shell and workflow layouts.
  Their order in `index.html` is part of the visual contract.

`use_printer_slot_interactions.ts` owns desktop slot selection, replacement
and clearing. Desktop and Companion send the expected current spool and the
target spool in one slot operation. A change of spool preserves both inventory
balances and records the assignment history. This applies to tagged and
untagged spools. **Update weight** targets the spool already in the slot and
submits a measured total, including the carrier. The Host subtracts the tare
and records a weight correction. A lower manual reading alone creates no print
usage. The desktop form and draft handling live in
`printer_slot_weight_interaction_model.ts`. The Host also accepts explicit
outgoing measurements from older clients. A legacy unload that supplies such
a measurement can record manual usage. Current slot changes omit both
measurement fields.

## Startup And Storage

`src-tauri/src/main.rs` is application wiring. Database location selection,
schema preparation, recovery snapshots, legacy storage migration, and the
Windows split-location merge live in `src-tauri/src/app_storage.rs`.

Storage changes must preserve these rules:

- inspect an existing database before applying a schema update;
- open a database left by an earlier run with `open_existing_read_only`. It lets
  SQLite roll back a write the app was killed in, which a read-only connection
  cannot do. Without that, startup fails or takes a good library for unreadable;
- never copy a journal or write-ahead log beside another database of that name;
- create and retain the appropriate recovery snapshot around destructive or
  migratory work;
- never replace a readable database with a weaker legacy candidate;
- keep device credentials and transport state out of portable data flows;
- treat Windows split-location conflicts as failures, not silent overwrites.

## Active Library Authority And Client Resilience

The persisted library role and target generation decide which authority a
desktop command may use. `ActiveLibraryGateway` and the narrower authoritative-
local guards route supported work either to the local `InventoryEngine` or to
the exact paired Host target. Client mode never treats the Client's SQLite
database as an alternate writable library. An unavailable, unauthorized, or
unsupported Host therefore returns an explicit error instead of falling back
to a local mutation.

Host-derived caches are scoped to the Host identity, library ID, and monotonic
target generation. Changing any part of that target clears incompatible cached
data and runtime authentication. A response that started under an older target
generation cannot update UI state, cache state, validation state, or
credentials after the target changes. Read-only last-good data may remain
visible during a bounded outage, but it must be labelled as cached and must
never be combined with the Client's unrelated local shadow data.

A spool list spanning multiple pages must have the same inventory and catalog
revisions before and after the read. A change triggers one fresh read from
page zero. A second change or a failed revision check preserves the previous
cache. A short first page completes in a single read. Inventory uses the
timestamp returned by the cache write when displaying live rows.

Client feedback follows the same authority state. It stays quiet while the
library role and initial request are unresolved, prefers one precise Host/cache
warning over a simultaneous generic request error, and clears fallback feedback
as soon as a settled live response is available again.

Credential-bearing writes are single-shot. Capability checks reject an
unsupported compound operation before its first partial write, and a transport
failure does not transparently replay an authenticated mutation against a
newly resolved address. Session renewal is scoped to the same Host target and
collapses concurrent renewal attempts; target changes and authorization
failures invalidate the complete runtime session.

[Host/Client resilience tests](QUALITY_GATES.md#hostclient-resilience-authority)
exercise authenticated requests, cache isolation and recovery over loopback TCP
using separate processes and databases. The installed-candidate gate repeats
the critical checks in packaged applications. Both share the loopback
boundary, so stable `.local`/mDNS discovery, route pinning, and HTTPS/TLS
identity require separate coverage.

### Shared project library

The Host owns the project models, print journals, photos, saved 3MF copies,
AMS plans and Trash. A standalone desktop uses the same SQLite operations.
Client requests bind to the paired Host, library ID and target generation.
The project repository serializes writes and stops on an uncertain receipt.
Reloading the library reads the committed revisions before editing resumes.

Moving a model to Trash keeps its data under the same revisioned identity.
Other desktops receive a small summary. Restoring returns the model and
album, while an explicit purge leaves only a deletion marker. The Host
rejects a stale revision for all three actions. AMS moves update the active
and removed lists together in the shared preferences record. Full v2
backups include retained items. Library status counts exclude them.

Library status uses the paired desktop overview route. The response contains
counts and automatic backup status without project names, files or paths.
The Host and Client exchange [build identifiers](UPDATE_CHANNEL.md) for
display. Clients check feature support separately and withhold live counts
when verification fails.

The Dashboard reads this summary for the current library and warns about
failed or overdue automatic backups. A Client may keep one summary in memory
for up to 24 hours, scoped to the exact Host URL, library and generation.
Folder paths, permissions and backup contents stay out of that cache.

Hosts advertising `backup-management-v1` support a separate desktop workflow
at `/api/v1/library/automatic-backup`. It requires a session and matching
device credential, plus CSRF validation on writes. Before local approval,
the pairing receives only its comparison code and library ID. Only the native
Host can grant or revoke access and register destinations. The grant belongs
to a library and pairing ID. The reported build helps populate the picker.
Remote changes select a registered destination by ID, stop the schedule or
request a fresh copy. Each change requires the reviewed policy revision and
returns the accepted request with the updated policy. An uncertain result
requires a fresh read before another attempt.

The scheduler and interactive operations share a lock and the same local
policy. After full backup preflight the writer rechecks authority, pairing,
grant and revision. Each folder has a separate history. Verification and
download accept only an ID from this history and check the exact file size,
digest, v2 restore preflight and library identity before returning a result.
The portable backup excludes the local policy. Full restore stays local.

New journal links store the printer ID alongside a name for offline display.
Automatic history cards also retain the ID when a 3MF is attached. Each
project changes page includes the current printer names, even if the page
has no new revisions. For older entries, the Host resolves only the returned
session IDs against the full usage log. These optional lookups stay in the
target-scoped repository. A rename leaves journal entries, slicer profiles
and project revisions intact. Missing links retain the recorded name.

### Printer changes and production runs

The planner stores an explicit printer ID per production run. A single
compatible printer can supply a suggestion. A matching live execution and
the printers in a completed journal take precedence for display. Choosing a
different printer model hides incompatible estimates until the user attaches
a matching export. Existing jobs keep their printer identities and usage.

[Project revisions](../../ui/src/lib/inventory_plate_revision.ts) preserve
the project key and, once there is history, the set of plate numbers. A run
with only failed attempts can accept a changed layout and part counts in a
replacement design `.3mf`. Completed, partial or reviewed production protects
the layout. To change it, start a new run. A `.gcode.3mf` for another printer
can update estimates directly when the layout, parts and materials match.
Changing printer model after meeting the production target opens the new-run
preview, whichever file the user selects first.

Confirmation closes the previous run. Its [saved plan](../../ui/src/lib/project_rounds.ts)
records the model digest, available printer profile, colours and per-plate
part counts, grams, time and layers. The journal and costs stay with that run.
Yearly statistics use the saved part counts. Older runs without a known
printer profile do not inherit a newer printer's profile.

Live tracking and completion checks use the current G-code estimates from
the project's preferences. Names and plate identity must agree before a
sliced weight can rule out a revision. A different estimate can trigger
manual review in Projects. Only an explicit decision links a differing estimate.
Ignored warnings are project preferences. During recovery, a passive history
card reserves its own run ID and becomes a competing plan once a new
production round starts.

Inspiration and Calendar read the project journals. Linked and automatically
collected copies of the same printer job share a run ID. Calendar can also
read recent unlinked jobs from trusted printers without creating projects.

### Project material matching

The [material classifier](../../ui/src/lib/project_filament.ts) uses the
material, product, preset and diameter. The [planner](../../ui/src/lib/project_materials.ts)
matches the resulting material and colour to inventory. A file filament
number identifies a slicer entry. Only assignment and live evidence identify
the physical slot on the selected printer.

- `PLA-S`, **Support for PLA** and preset `GFS02` identify the same support
  material. Plain PLA, PLA Silk and **Support for PLA/PETG** (`GFS05`) remain
  separate even if their colours match. Conflicting profiles require review.
- **TPU for AMS** (`GFU02` or `GFU98`) needs explicit product or preset
  evidence. Generic TPU alone cannot establish that variant. Bambu TPU-75A
  and presets `GFU06` and `GFU97` identify the 2.85 mm series. On P3C and H3C
  the roll keeps its integrated AMS slot when fed through the bypass. On a
  P1S the planner checks for external feed for ordinary TPU and flags the
  wider series for a diameter check.

For a loaded match the printer must have a live MQTT connection and a report
within two minutes. An exact RFID match takes priority. An explicitly assigned,
untagged TPU roll can also match with consistent slot metadata no older than
ten minutes. A suggested profile alone cannot assign a roll. The planner
subtracts reservations per roll. A ready match needs one roll that can cover
the requirement. Waiting for a running print also requires enough material
for the shared demand. See the [status guide](../USER_GUIDE.md#check-filament-before-printing).

## Data Consistency And Request Responsiveness

Catalog refresh uses a Host-owned job coordinator shared by local commands and
authenticated Companion routes, including the legacy synchronous adapters.
Schema 6 stores the normalized request, authority identity, process owner and
terminal result. An immediate transaction admits at most one running job per
library; replaying an ID returns that receipt and a changed payload is rejected.
The worker survives request cancellation and ordinary server restart. Vendor
network work runs outside the credential/authority gate. The worker reacquires
that gate and validates its original library, target generation and credential
profile before atomically importing catalog rows and recording success.

Adding a brand is one request, not a job. The preview and the insert use the
same comparison, and the insert must name the dataset version that was shown.
The Host downloads the brand itself and rechecks its authority before the
insert, which is a single transaction that never updates an existing row. The
catalog stops at `CATALOG_LIST_MAX_ROWS`, the most rows any catalog list
returns, so an added brand cannot push other rows out of sight. A Client
requires the `catalog-brands-v1` capability and reports a lost answer as
uncertain without repeating it.

A suggested color is not a user edit. **Auto-fill visible missing swatches**
sets only `hex_color`, and only on rows without a usable color, so a later
bundled catalog or vendor lookup can still correct the row. A color the user
changed or saved for one row goes through `update_master_catalog_entry`, which
marks the row as edited and keeps later catalog data out. A Client requires
the `catalog-swatch-fill-v1` capability for suggested colors, because an older
Host could only store them as edits. Both writes report a lost answer as
uncertain without repeating it.

Version 0.60.0 and earlier stored every suggested color as an edit. Such a row
looks the same as one the user edited first, so nothing clears the mark
automatically. **Swatch quality** lists edited rows whose color equals the
app's suggestion and that were saved within two seconds of another such row,
and the user chooses which ones to release. The Host shows the result of the
bundled catalog for each row by applying it to a temporary copy of the catalog
in memory. The copy also knows which rows are in use, so a row that is merged
into another one shows the values its rolls and purchases get. A release
carries the saved time that was shown and skips rows that changed since. It
clears the mark, sets the source to `unknown` and applies the bundled catalog
at once. That step only merges spellings that are `seeded`, so a released row
ends up as shown whichever other rows are released with it. The setting
`catalog_color_released_times_json` keeps the saved times of released rows, so
the rest of a run stays in the list after a partial release. Portable backups
include it. Clients require `catalog-color-review-v1`.

At startup, before the bundled catalog, `database_catalog_case_merge.rs` joins
rows of one vendor whose names only differ in upper and lower case. Rolls and
purchases follow to the row that is kept. An edited row's values win, and two
edited rows with different values stay apart. The bundled spelling is kept
unless the user renamed a bundled row. The bundled catalog reuses a row that
only differs in case instead of adding a second one.

Read-only job status recovers orphaned process owners and workers that have
finished without recording a terminal failure. A process-local registry tracks
live workers by canonical database path, job ID and unique registration token.
Catalog reset interrupts running jobs; full reset/restore clears the operational
ledger, which is excluded from portable backups. Neither recovery nor the UI
automatically resubmits an interrupted or missing ID. The UI persists a request
before starting it, follows authoritative status across route/window reloads,
and fences late updates by the exact source identity and target generation.

`InventoryEngine` is the transaction boundary for user-visible inventory
changes. A command that changes a spool, related locations or loans, weight
readings, print jobs, and history must commit all of those records together or
leave all of them unchanged. Lower database helpers that already own a
transaction expose an internal connection-based variant when they need to join
an engine transaction; nested independent transactions are not an acceptable
substitute.

Wishlist receipt can include an optional home-location ID or name. The receipt
transaction resolves or creates the active generic location, assigns it as both
home and current location for every received spool, records the receipt history,
and updates the remaining queue quantity together. Blank or omitted locations
preserve the legacy unassigned behavior. Client receipts with a location require
the Host capability `wishlist-receipt-location-v1` before any mutation; an older
Host returns an explicit update message without a partial receipt or retry.

Compound detail and statistics responses use one deferred SQLite read
transaction. Every query contributing to a response therefore observes the
same database snapshot, even if another connection commits while the response
is being assembled.

The statistics value/cost report is calculated only in Rust from recorded
weights, purchase price, and purchase currency. Inventory value uses the
current active-spool snapshot, while material cost uses the report's half-open
UTC period. Amounts remain partitioned by currency and ownership; missing or
invalid input contributes to explicit row and weight coverage instead of a
zero value. Trace payloads are deterministically capped at 2,000 rows, but the
totals and coverage stream every matching row inside the same read transaction.
The additive nullable report field lets a newer Client expose an older Host as
unavailable without introducing a divergent local calculation.

The inventory-overview contract keeps rolling usage distinct from its existing
30-day totals. Its twelve-month series contains the current local calendar
month and the preceding eleven months, zero-filled and ordered oldest to
newest, from printer-linked jobs and persisted Bambu Live usage sessions. The
`consumption_12m_available` flag defaults to false when an older host omits the
new fields, so a newer client can request an upgrade instead of treating absent
history as zero. The UI derives the chart headline from the same normalized
buckets it renders, and the client Dashboard snapshot cache carries both the
series and its availability state.

The Companion server treats SQLite, credential-store, catalog-network, and
other blocking work as blocking operations:

- Axum handlers submit that work through the bounded Companion blocking
  executor instead of running it on async worker threads;
- request middleware performs database-backed session authorization through
  the same boundary;
- the in-memory session store removes expired sessions and enforces a fixed
  capacity, evicting the oldest session first.

Keep these boundaries explicit when adding a route. A fast handler may validate
headers or transform an already-loaded value directly, but it must not open
SQLite, contact a remote host, or access an operating-system credential store
on an async worker thread.

Desktop client commands follow the same principle through a separate bounded
blocking executor. It admits at most 32 operations and runs at most eight at a
time. Host reads, pairing, supported writes, cache refreshes, and library-sync
settings clone the owned application state and move the complete synchronous
network, credential-store, and database chain behind that boundary. A wrapper
must not acquire the credential-mutation gate or perform part of a write before
delegation. Bambu and eSUN catalog refreshes deliberately retain a longer
reviewed network budget, but they do not run on the UI invoke path.

Tauri runs synchronous commands on the main thread, where any wait freezes the
window. Commands that use SQLite, a lock or the credential store on this
computer therefore go through `run_local_blocking`, which has its own eight
slots so that slow Host requests cannot delay local work. Only the quick window
and fixed-answer commands named in the executor's test stay synchronous.

## Bambu Live Boundaries

The Add Printer dialog binds local creation and optional Live setup to the
same reviewed library ID and target generation. Each write checks that target
under the role-transition lock. If the library changes between writes, the
created printer remains and the obsolete Live setup stops before TLS or
credential storage. Closing the dialog clears its access-code draft.

Settings binds printer edits and delete confirmations to the library and target
generation where the user opened them. A local edit saves the printer layout
and optional Live configuration in one SQLite transaction. If persistence
fails after a secure-store change, the credential handler restores the previous
access code. Confirming a new TLS identity releases the shared lock during the
network handshake. Before any credential write, Settings and Add Printer check
the library, target generation, credential profile and the selected printer’s
trust version again. SQLite assigns each printer a new version on creation,
layout writes and slot assignment changes. Connection settings and changed TLS
fingerprints invalidate that version in the transaction that saves them. A
heartbeat with the same identity can update progress during the handshake,
and the save keeps that latest observation. Paired edits use the Host printer endpoint with `require_existing`.
Older Hosts accept the edit using their original upsert behavior.

Passive local discovery is a convenience path, not printer authentication. The
listener joins the Bambu SSDP multicast group on each selected private IPv4
interface and treats UDP 1990 and 2021 as independent best-effort announcement
ports, so another application owning one port does not disable discovery. An
untrusted advertised address and serial may fill a setup form, but a saved
printer address may change only after the stored serial and SPKI pin verify the
candidate over TLS. Settings discards discovery results when the editor,
network interface or library generation changes. Manual recovery checks the
reviewed library ID and generation when reading the saved connection and again
when committing the new address. The TLS handshake runs outside the shared
role-transition and credential lock. Discovery and recovery never read or send an access code.

When a trusted Live connection fails before any different TLS identity is observed,
automatic address recovery uses a cooldown scoped to the printer, library,
generation and credential profile. It discovers
private-LAN candidates, considers only the saved serial, applies the same TLS
pin proof as manual recovery, and compares each candidate against the original
poll binding before probing. A second authority check and a conditional SQLite
write discard results made stale by a library switch or printer edit. An untrusted or changed
identity remains blocked for explicit user review; automatic recovery cannot
turn discovery metadata into trust.

The live-printer path is intentionally ordered:

1. `bambu_printer_discovery.rs` listens briefly for local Bambu announcements
   on a user-selected private interface and treats all announcement metadata as
   untrusted until the TLS identity check passes.
2. `bambu_tls_identity.rs` extracts the certificate identity and requires the
   configured serial plus locally approved SPKI before authentication.
3. `credential_store.rs` resolves reusable secrets through a machine-local
   profile backed by macOS Keychain or Windows Credential Manager.
4. `bambu_live_poll_scheduler.rs` owns one cancellable worker per enabled
   printer in the authoritative library. `bambu_live_stream.rs` authenticates on
   the verified TLS connection and subscribes to that printer’s report topic.
   `bambu_live_stream_reports.rs` processes deltas in arrival order, writes
   run and spool transitions promptly, and groups routine telemetry writes.
   Reconnects begin with a new observation baseline.
5. `bambu_live_observation.rs` merges partial observations.
   `bambu_live_job_details.rs` records the filename, plate, layers, distinct
   reported IDs and explicit slicer-to-tray mapping, with per-field
   timestamps. An early `project_file` mapping can attach to an active run
   only with a fresh matching positive subtask ID and compatible start time.
6. `bambu_live_matching.rs` evaluates exact RFID and metadata candidates.
   The Host resolves MQTT `tray_info_idx` offline against 103 system filament
   IDs, including 30 Generic presets. The catalog records the inherited
   `filament_id`, name, vendor and material from Bambu Studio’s `BBL.json`
   bundle `02.09.00.89`. Across 16 printer models and 0.2, 0.4, 0.6 and
   0.8 mm nozzles, each product kept the same ID wherever supported. The
   Host can resolve additional system or custom IDs from a local Studio
   installation. [Built-in Generic filament IDs](#built-in-generic-filament-ids)

   A paired desktop can explicitly share a snapshot of custom `P…` identities
   with a Host advertising `studio-profiles-v1`. The native command scans
   Studio’s user filament folders again before publishing and compares the
   digest with the preview. Each entry contains only the filament ID and
   normalized name, vendor and material. Unresolved definitions carry a
   null profile to block guessing. The browser cannot supply paths to the
   native command. The authenticated `/api/v1/library/studio-profiles` route
   derives the source from the matching session and paired device. A write
   must match both the library and the previous device revision. A missing
   receipt requires a fresh read. No write is queued for replay.

   The Host keeps one nonportable snapshot per pairing, including an empty
   revision after withdrawal. Revocation and library changes remove snapshots.
   Matching merges active sources with the Host’s local Studio files. A
   conflict, incomplete definition or failed lookup blocks inference for that
   ID. The writer rechecks source revisions and current stock inside the
   slot transaction. If a complete, fresh idle report confirms an untagged
   custom ID absent from all sources, the sole available single-colour roll
   of the same polymer within 13 OKLab points can fill an empty slot. A
   competing colour, product evidence, manual clear or other slot claiming
   the roll prevents that inference. This records a correctable estimate.

   For 29 Generic presets, the Host compares the reported AMS color to
   untagged rolls of the same polymer and grade. For a new assignment it
   excludes Bambu rolls, loans, depleted stock and rolls assigned elsewhere.
   The material and product name supply grade evidence, including CF or GF reinforcement.
   For example, eSUN PETG+HS qualifies for both Generic PETG (`GFG99`)
   and Generic PETG HF (`GFG96`). Generic PLA High Speed (`GFL95`)
   requires HS or High Speed PLA.

   To fill an unassigned slot, the Host requires a fresh report containing
   the preset, material, color and both empty RFID fields. It considers all
   eligible rolls within 13 points of the reported color (OKLab distance ×
   100) before limiting the displayed list. One matching single-swatch roll
   can fill the slot. When all matches share the vendor, material, product
   name, color name and swatch, the Host can also select the sole started
   roll if every other roll still has its full initial weight and no recorded
   consumption. Positive consumption or a remaining weight below the initial
   weight identifies a started roll. Three identical black PLA+HS rolls
   with partial balances still leave the slot unassigned for manual selection.
   RFID identities and manual slot choices take priority. The MQTT matching
   tests in `src-tauri/src/bambu_live_generic_profile_tests.rs` exercise all
   30 presets through slot assignment, along with ambiguous candidates,
   manual clears and repeated reports.

   Generic PLA Silk (`GFL96`) identifies a finish across vendors. It can
   match either stored component color of an eSUN Silk Magic roll. Named
   product and Silk matches use the four-point lead rule. Among otherwise
   identical rolls, documented use can favor one over its unused duplicates.
   When a mapped plate has a generic or unrecognized profile, a more precise
   compatible AMS preset can identify the roll. The plate supplies the
   per-filament gram totals. Paired clients receive the Host’s assignment
   and candidate spool IDs.
7. `bambu_live_usage.rs` applies slot and weight/session rules after matching.
   For an idle printer, a fresh untagged profile can disprove an older assignment.
   A resolved vendor and product series can contradict the assigned roll even
   when its color is close. The margin for choosing a replacement still applies.
   Slot reconciliation releases that roll and assigns an eligible, clearly
   leading candidate in one transaction. An unresolved replacement leaves
   the slot open for review. The swap preserves recorded weights and usage.
   An explicit blank AMS profile releases an older untagged assignment while
   the printer is idle. The first report in a continuous blank period dates
   the clear so a later manual choice survives repeated reports and reconnects.
8. `bambu_live_persistence.rs` stores the final observation and state-change
   events.
9. `bambu_live_sync.rs` keeps the matching-before-usage orchestration explicit.

Desktop and paired clients read the same printer overview. Its optional
`active_job` contains the display name, filename, plate, layers and last job
activity for an online, trusted printer. Phase, progress and remaining-time
reports advance job activity. A temperature or layer update retains that
activity time. After subscribing, the trusted Host requests one full status, and downloads the
identified 3MF from the printer’s cache using pinned FTPS. The reported plate
index has priority. For a multi-plate archive without an index, Live compares
the execution’s reported total layers with each sliced plate’s G-code header.
Only a unique match across readable headers supplies the estimate. A later
index or corrected layer count updates the selection. Plate metadata supplies
planned consumption and identifies slicer settings. A physical feeder
or an explicit filament mapping ties the profile to a slot. Ranked inventory
alternatives use the palette color and relative evidence in the current library.
Existing RFID and deliberate assignments take precedence. At a confirmed end,
the usage session records the plate estimate once. A cancellation uses the
last fresh progress percentage and plate grams. For an interrupted multi-filament
plate, a single confirmed feeder can receive the estimated mass up to its planned
share when observation covers the run from startup through the stop. The
current MQTT subscription must have observed the active phase, zero progress
and layer zero for that execution. These values may arrive in separate reports.
A reconnect or a gap longer than three minutes clears that startup evidence.
When all planned filaments map to distinct slots and all those slots have fed, their
planned masses determine the proportional shares of the estimate. Uncertain
shares stay unallocated in the job total. Accepted AMS estimates update
remaining stock independently. A net reduction already applied to a confirmed
feeding roll during the run counts toward that roll’s final stock deduction.
For each roll, the app adds the prior signed milligram remainder to the
uncovered file estimate, debits stock in whole grams and carries the difference
forward on that roll. The remainder and stock debit commit with the finished execution.
Absolute weight readings establish a fresh balance, while slot changes preserve the remainder.
The job keeps its file-based quantity, including when its allocation across
several rolls is unknown. An AMS weight update alone cannot create a job or
change the usage of a completed job.

For file-based sessions, [plate settlement](../../src/backend/database_plate_usage.rs)
keeps job attribution and stock changes separate. Use `plate_estimated_mg`
for the job and `plate_added_mg` for each allocated share. Whole-gram
`used_g` shares come from successive rounded cumulative totals. The
`LIVE_PLATE_USAGE_SETTLED` event reports any remaining `unallocated_mg`.

Each roll's positive net AMS decrease covers its own estimate before the
rounding remainder is applied. In the event, `covered_by_ams_g` is capped at
each roll's whole-gram share and `inventory_debited_g` counts only the extra
deduction at settlement. To reconcile stock, compare the actual AMS changes
on each roll with that extra deduction. Adding the two event fields can miss
an AMS decrease beyond a roll's share. See the [worked example](../USER_GUIDE.md#why-job-usage-and-stock-can-differ).

For an internal `plate_N.gcode` member, require the exact safe job name, a
consistent plate index and a matching G-code layer count. Only a 550 for
both exact paths permits a second suffix on the same pinned FTPS connection.
When later MQTT deltas omit file details, the display and preview may reuse
the verified plan of the unique matching open execution. This projection
never advances MQTT field clocks or supplies evidence for another execution.

Direct integrated AMS gram readings carry a separate provenance clock. A
small positive offset from inventory can still establish a per-execution
low watermark after a physical RFID feeder is confirmed. Only further lows
debit the roll. That change counts toward the existing per-roll settlement.

A Host advertising `usage_supported` accepts a matching sliced export with
the project revision in one `save_sliced_project` request. It parses the
archive itself and stores bounded per-plate metadata, layer counts, a digest
and the import time in `project_library.usage_slice`. The toolpath is transient.
Attaching `.gcode.3mf` estimates to a saved design verifies the existing
source and retains its original `.3mf` even when the request sends only the
new slice and preferences. A plain `.gcode` file lacks the required archive.
Project reads omit the private slice. Replacing the estimates invalidates a
slice whose digest or plate keys no longer match. A desktop paired to an older
Host can still attach estimates and submit an original file for manual review.

When a project is open, the desktop checks completed links with missing usage
against the original printer and session. A targeted lookup covers jobs older
than the recent history window. The Host may fetch a specific printer archive
over trusted FTPS using the name observed during the job. A short-lived
in-memory receipt is bound to the library, generation, session, printer and
connection identity. Automatic recovery requires the latest execution on that
printer, a complete journal link, an earlier project import and an identical
archive with matching plate, layers and allocation. The Host rechecks the
project in the write transaction. A single verified source requires explicit
review. Without a verified source the user can supply the original export.
Unlinked jobs remain accessible from the optional printer log in Calendar.

The desktop can submit an original sliced export through the authenticated
project exchange to fill missing usage on a successful Bambu Live session.
The owning database checks the parsed file against the stored execution and
historical feeder mapping in one transaction. The history-only receipt, plate
estimate and allocations commit together. This operation leaves live stock,
fractional balances and AMS receipts untouched. An identical request returns
the existing receipt. A Client with an uncertain write refreshes history
before offering another submission.

For recovery only, multiple feeder IDs in one slot can resolve to one surviving
historical roll. Exact RFID observations from that printer and execution must
agree across the registrations. A tray UUID and tag UID are aliases only when
observed together. Without the start marker, this case also requires both
progress records at 100%, a one-to-one filament mapping and an exact AMS
weight sync for every registration in every slot, keyed to the execution and
at or after first feed. The readings establish identity. The sliced plate
supplies the grams. The Host resolves the IDs again on save, without replacing
the original feeder evidence or changing live settlement.

A printer can leave filament loaded after a cancellation. During layer zero,
Live keeps the reported AMS position visible. Once printing reaches a positive
layer, a recent feeder reading from the same run can identify the spool even
if its slot number never changed. A layer update can confirm that reading for
an open run before the plate file arrives. When the printer supplies no layer
number, a fresh positive progress report from the run serves as the fallback.
A file download alone supplies no new feeder evidence. If an additional feeder
appears during printing, the allocation rules account for a possible refill.

MQTT diagnostics starts from the Settings snapshot already on screen and
samples later published snapshots. The observer subscribes to the printer’s
report topic at QoS 0. Job observation accepts recognized status or job
fields and rejects reports from a known older or conflicting execution.
Recognized job fields retain individual observation timestamps. Routine
updates may be merged before publication, so an intermediate raw field, its
arrival time, and the original order or repetition of reports can be absent
from the CSV. Capture counts refer to values sampled by Settings. A paired
Client sees the Host’s filtered projection without the raw MQTT payload.

Desktop and Companion printer deletion share the Bambu access-code cleanup in
`printer_credentials.rs`. Before removing a printer or its Live connection,
the app snapshots its current and superseded codes and reads back each vault
entry after deletion. A failure restores the snapshot. After code rotation,
SQLite retains the bindings that still need cleanup. Startup retries them even
if the printer has no active code. Completing cleanup updates only the retry
list on the matching configuration, preserving newer Live observations.

Weak color or name hints must never outrank an exact RFID identity or a
deliberate manual override. Persistence remains after enrichment so readers do
not observe a partially processed state.

An initially implausible AMS change stays pending for its exact RFID roll and
assigned slot. A completed RFID reread can corroborate a weight observed before
the reader started. For a large discrepancy, another print fed by that roll or
three fresh weight reports at least five minutes apart can also confirm the
estimate. Each series spans at most seven days. Its readings must stay on the
same side of the inventory balance and fit within two percent of nominal
capacity. An ordinary repeated estimate within that tolerance of inventory
preserves the file-based debit. A change in roll, slot, capacity or a manual
weight correction invalidates the earlier evidence.

The pending series follows a known plate debit across jobs. For example, an
earlier 490 g reading can confirm a new job's 490 g starting balance after an
offline period. The inventory difference that predates the new job covers
none of its plate consumption. Each completed plate retains its full usage.

Explicit acceptance remains available while the Host awaits corroboration.
The authoritative engine requires an online, MQTT-connected and settled
observation, fresh identity and weight evidence newer than any manual cache
clear, the assigned loaded slot, and one unique exact RFID match. It re-derives
the estimate and compares the expected stored weight inside a
`BEGIN IMMEDIATE` transaction. The virtual AMS scale, its weight reading,
and correction history record the inventory change. Historical jobs are
created only from observed executions.

Automatic live-weight sync starts its own immediate transaction before reading
the spool and holds it through classification and all related writes. This
serializes it against explicit acceptance and prevents a stale background
decision from overwriting the correction. Observation merging also starts a new
weight-evidence generation when the effective UUID/RFID identity, loaded state,
or identity-bearing spool metadata changes; an earlier roll's percentage or
weight timestamp must never carry into a new exact match.

Refused estimates are stored as `LIVE_AUTO_WEIGHT_REJECTED` and
`LIVE_AUTO_WEIGHT_IGNORED` for troubleshooting. At startup and once a day,
`database_printer_event_cleanup.rs` keeps the first of each distinct reading
per UTC day and deletes readings older than 90 days. It skips the last 24
hours, Client installations and unrecognized payloads. It also keeps every
reading from the days around a run whose plate usage is still unrecorded,
because a refused reading can disprove a roll match there. Other printer events
are never deleted by this cleanup.

### Built-in Generic filament IDs

Studio adds `Generic` before each preset name below. MQTT reports the ID in
`tray_info_idx`. The full catalog is in `src/data/bambu_studio_system_filaments.json`.

| Materials | Preset name and filament ID |
| --- | --- |
| ABS, ASA | ABS (`GFB99`), ASA (`GFB98`) |
| PC | PC (`GFC99`) |
| PETG, PCTG | PETG (`GFG99`), PETG HF (`GFG96`), PETG-CF (`GFG98`), PCTG (`GFG97`) |
| PLA | PLA (`GFL99`), PLA High Speed (`GFL95`), PLA Silk (`GFL96`), PLA-CF (`GFL98`) |
| PA, PPA | PA (`GFN99`), PA-CF (`GFN98`), PPA-CF (`GFN97`), PPA-GF (`GFN96`) |
| PE, PP | PE (`GFP99`), PE-CF (`GFP98`), PP (`GFP97`), PP-CF (`GFP96`), PP-GF (`GFP95`) |
| PHA, EVA | PHA (`GFR98`), EVA (`GFR99`) |
| BVOH, HIPS, PVA | BVOH (`GFS97`), HIPS (`GFS98`), PVA (`GFS99`) |
| PPS | PPS (`GFT97`), PPS-CF (`GFT98`) |
| TPU | TPU (`GFU99`), TPU for AMS (`GFU98`), TPU(2.85mm) (`GFU97`) |

### Integrated AMS positions

The printer catalog supplies capacity, unit ID and bit offset for the
[AMS 3P](https://csm.bblcdn.com/hub/92ef8bbb7bfa4119bd6f5281ca499388.pdf#page=5)
and [AMS 3H](https://csm.bblcdn.com/hub/42623ece806342b5b69093606c61dbcb.pdf#page=6).
The Host stores one-based unit and slot numbers. Live unit 33, tray 6
therefore maps to `_ams_34_slot_7` on the P3C. The H3C reports unit 32.
Use [Bambu Studio’s tray offsets](https://github.com/bambulab/BambuStudio/blob/e80c5de18619d4a242c687fe2684c53fe4501ed9/src/slic3r/GUI/DeviceCore/DevFilaSystem.cpp#L625-L636)
for global bit masks and local slot numbers for per-unit masks. The front
row contains odd positions. An empty slot or a missing update never shifts
the remaining spools.

On integrated racks, match each PrintTool to its home address (`addr_id`).
Its current `id` changes when mounted. A partial nozzle report can update
a tool, but only a complete inventory consistent with both `exist` and
`hc` can establish a missing tool. Keep filament sources (`snow` and
`ams.csl`) separate from tool positions. A P3C can set all seven tray
presence bits with only five tools installed. Treat a tool-less position
with a transparent black placeholder, negative weights and no roll
evidence as visually empty. This correction must never synthesize an
unload event or clear a manual assignment. Opaque black and a generic
filament profile without an RFID remain valid.

Merge `zone_info` readings by AMS and zone, using local `zone_slots`.
Keep `humidity_raw` (relative humidity in percent) separate from
`humidity` (the five-level index). Prefer unit or ambient readings for
the overview. Keep the two-slot drying zone's readings with its slots.

### Printer setup for camera and plate previews

**Model and camera** is a per-printer option under Bambu Live. The Host or
standalone app owns the printer credentials and TLS pin. Media reads require
an enabled integration, the media opt-in, the current trusted binding and its
saved access code. MQTT, camera and print-file availability are independent.

| Feature | Printer-side setup |
| --- | --- |
| JPEG camera | P1P, P1S, A1 and A1 mini deliver one JPEG per read over pinned TLS on port 6000. |
| RTSPS camera | Enable **LAN Only Liveview** on X1, X1 Carbon, X1E, P2S, P3C, X2D, H2D, H2D Pro, H2S, H2C and H3C. The library authority connects to port 322 on the configured printer. The viewing desktop needs H.264 playback. |
| Plate preview, planned filament weight and bed type from the print file | On affected firmware, including H2D 01.03.00.00, H2S 01.02.00.00 and P2S, insert the model's supported USB drive or SD card and enable **Store Sent Files on External Storage** under **Print Options**. The printer may expose only the externally stored copy over FTPS. |

Bambu Studio [checks the advertised camera protocol](https://github.com/bambulab/BambuStudio/blob/e80c5de18619d4a242c687fe2684c53fe4501ed9/src/slic3r/GUI/DeviceManager.cpp#L3694-L3711) separately from file access. Enabling **LAN Only Liveview** does not require switching the entire printer to LAN Only mode.
Firmware-specific storage and LAN live view settings are documented in the
[printer setup reference](https://github.com/greghesp/ha-bambulab/blob/main/docs/setup.mdx#printer-requirements).

### Kontrollrom dashboard design

The desktop Dashboard presents one printer at a time. The printer selector and
inventory summary share a sidebar. The selection survives restarts for the same
mode, Host URL, library ID and target generation. A print starting on another
printer leaves the selection in place.

The model or camera, job details, temperatures and AMS slots fit together at
1200 × 720 and stack on narrow windows. A Live printer with media disabled
shows telemetry and job details. A manually configured printer shows recorded
jobs and assigned rolls.

A paired Client calls its authenticated Host through
`/api/v1/library/printer-media`. The native command checks the selected
library and generation before routing the request and checks the target again
before returning Host media. The Host rechecks the printer binding before
serving pictures or video. Cached or offline Clients suspend media requests.

**Model** displays the selected plate's PNG from the sliced 3MF. An active job
shares the accounting worker's archive read. The native plate cache keys the
image by archive SHA-256 and plate number within the library, generation,
credential profile and printer binding. An idle printer can display its last
successful plate even after a later cancellation. Sparse MQTT updates preserve
the current job's confirmed image. Evidence of a different job or plate clears
it while the new image is being fetched.

Some printers report `FINISH` at 100% with the task name but no job details.
With no active execution, the [idle preview lookup](../../src-tauri/src/bambu_live_plate_preview.rs)
can display the last successful plate if the name matches, both subtask IDs
agree when present, and no pinned archive or plate conflicts. This lookup
does not associate an image with an unidentified execution.

**Automatic project history** uses the active plate download on the Host or
standalone installation when both automatic history and printer media are
enabled there. The library keeps the slicer metadata and optional validated
PNG once per printer, archive SHA-256 and plate. The usage ledger identifies
individual executions. Only successful, non-conflicting runs with matching
evidence can retrieve the archived data by run ID through the authenticated
media endpoint. The authority checks the most recent 150 runs per printer.
Disabling collection preserves the archive.

**Project library** lives in the authoritative SQLite database. Standalone
desktops use their own library. Paired desktops use the Host for both reads
and writes. The projects endpoints require the session, CSRF token and the
matching device credential. The desktop checks the Host URL, library ID and
target generation. Saving an original 3MF copy is on by default for new
imports. Each desktop remembers this choice per library. Clients fetch
the original separately when requested.
The Host verifies the SHA-256 before saving each source.

The authority keeps each original in `<database name>-projects/` beside the
database, named by its SHA-256. The row holds the file name, SHA-256 and size.
[`project_files.rs`](../../src/backend/project_files.rs) flushes and rereads a
file before the row refers to it. Startup moves originals out of rows written
by version 0.60.0 and earlier and leaves a row as it was when that fails. A
missing or changed file shows the project without a saved copy, and the user
can add it again. Lists only compare the size, so a changed file of the same size
shows up when it is opened. Portable backups and the project endpoints still carry the
whole file. A file no project uses moves to `unused/` at startup and is deleted
after 30 days, so a recovery snapshot of the database can be put back until
then. Copy the folder along with the database file.

Project edits, production journals, favorites, tags, albums, AMS projects
and deletion markers have monotonically increasing revisions. A transaction
checks all expected revisions before committing the batch. The desktop
stops writing after an unconfirmed result so the user can reload and review.
The project monitor checks for changes every 25 seconds.

The Host or standalone desktop can link a newly observed print to a planned
plate. This per-library option defaults to on and is independent of passive
history. The monitor requires a fresh trusted printing observation followed
by a unique successful session, explicit plate, matching names and sliced
totals, and no conflicting recorded colors. A cleared status only triggers
a history lookup. An abort, competing plan, manual copy or fulfilled target
leaves the decision to the user. Historical recovery never writes links.

The monitor consumes each automatic opportunity once and saves the journal
through the revision-checked repository. An open Client can accept a pure
automatic journal append if it has no pending writes and all other fields
are unchanged. Undo removes that link and its reviews from the current
round. A misprint keeps the execution and cost while reducing the count.
Neither action writes to the printer usage ledger.

On first use the desktop imports its matching legacy IndexedDB records and
preferences. It leaves the old stores intact for recovery. A matching Host
project keeps its journal and existing fields. An incoming matching design
can supply a missing album, original, name, favorite or tags. Tombstones
prevent resurrection by older devices. Recent navigation stays per device.

**Camera** uses a manual read, 10, 30 or 60 second intervals or Live. A new
printer opens on Model. Opening a JPEG camera starts in manual mode, with
one read per second in Live. Opening an RTSPS camera starts in Live. A
single read waits for a fresh independently decodable frame. Hiding the
window or leaving Camera stops new reads and releases the decoder. Choices
in the current window are scoped by mode, Host, library, target generation,
printer, model and connection identity. Reconnecting to that target resumes
the selection with a fresh read.

**RTSPS** is a read-only native path on the library authority. The only
endpoint is `/streaming/live/1` over pinned TLS on the configured peer.
The [printer video protocol](https://github.com/Doridian/OpenBambuAPI/blob/main/video.md)
uses RTSP DESCRIBE, SETUP and PLAY. The authority checks the current
media binding before answering a Digest challenge with the saved LAN
credential. It ignores alternate destinations, rejects redirects and
accepts only a single safe track name at the fixed endpoint. It never
falls back to plaintext RTSP. The same connection carries interleaved
[RTP/RTCP](https://www.rfc-editor.org/rfc/rfc3550) and
[H.264 packets](https://www.rfc-editor.org/rfc/rfc6184). A sequence gap
discards the incomplete picture and requires a new IDR.

Some P3C cameras send an interleaved RTCP sender report before the PLAY
reply. The reader queues up to 512 early packets totalling at most 1 MiB
on the negotiated channels. It validates the response and session before
processing those packets in order. The Client receives a fixed failure
stage, never a raw protocol reply. Local playback errors are separate
from transport, negotiation and packet errors.

A live view supplies `camera_cursor=start` and then the cursor from its last
response. The Host checks the paired device and session before a camera
read and again before releasing a picture. The printer binding is checked
independently. RTSPS terminates on the authority. The paired connection
follows the existing [LAN transport policy](../../SECURITY.md#trusted-lan-companion-safeguards).
The cursor identifies a position in a short memory buffer
and grants no access. Viewers share the physical connection for a given
authority and binding. The live lease expires after three seconds without
renewal. Each feed holds at most 120 pictures and 2 MiB of compressed data.
A batch contains up to 60 pictures. A paired desktop normally requests one
batch per second. Manual and interval reads omit the cursor.

Each paired read verifies the Host before sending credentials. Camera reads,
health checks, bundled Companion files and ordinary library traffic use
[separate per-peer budgets](../../SECURITY.md#trusted-lan-companion-safeguards).
The Client slows down live JPEG and RTSPS reads on slow replies, yields to
Dashboard retries, and backs off on HTTP 429. The native read path supplies a bounded
`retry_after_seconds` hint from the response header. Writes are never replayed
by this mechanism. After a pause the decoder rejoins at a keyframe.

During brief throttling the Dashboard keeps the last verified view and its
original capture time for up to 15 seconds. This grace period is scoped to
the Host, library and target generation. A 429 cannot establish a connection,
invalidate pairing or promote a cached snapshot to live. A throttled revision
check defers the full refresh until the Host answers again. Settings can
retry a short public health check once against the same reviewed target.
Both sides record rate limits in the local operational log by category.

The native Client checks the cursor, sizes, H.264 parameter sets and picture
types before returning compressed samples to the WebView. The desktop
uses [WebCodecs](https://www.w3.org/TR/webcodecs-avc-codec-registration/)
and paints the same decoded stream on the panel and enlarged view. A
WebView without an AVC decoder API can display independent keyframes through
its built-in MP4 player. Camera data stays out of project history and the
offline cache. The browser Companion has no new camera route or permission.
See the [media regression checks](QUALITY_GATES.md#kontrollrom-media).

## Verification

Run the complete contract before submitting structural changes:

```bash
npm run verify
```

Focused Rust work can start with:

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy --workspace --release --all-targets -- -D warnings
```

Architecture tests guard the core-crate import, startup ownership, and the
Bambu Live orchestration boundaries. Update a guard only when the replacement
boundary is equally explicit and covered by behavior tests.

The accessibility gate has two layers. The isolated AppModal harness exercises
focus order, focus return, keyboard trapping, Escape, and 200% zoom. The
data-backed axe analysis renders the sanitized application fixture and checks
Dashboard, Inventory, Loans, Printers, Statistics, and Settings after each page
has loaded real fixture evidence. Both layers run in `npm run smoke`; a static
component-only assertion is not a replacement for either browser pass.

Performance regression contracts and the current budgets are documented in
[`PERFORMANCE_BASELINE.md`](PERFORMANCE_BASELINE.md).
