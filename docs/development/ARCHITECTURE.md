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
watcher and Bambu Live observer, stops scheduling new blocking polls, and joins
or aborts the owned async tasks within fixed deadlines. It then shuts down the
Companion HTTP listener and local-service advertisement under the reconciliation
gate before allowing the final process exit. This prevents a network watcher or
late startup reconciliation from rebinding Companion during shutdown. A sync
printer poll already executing on a blocking thread remains best-effort and is
bounded by its network timeouts. Native operating-system termination paths such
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
- `vendor_lookup.rs` owns vendor lookup orchestration and network behavior;
  reusable HTML, color, handle, and weight parsing lives in
  `vendor_lookup_parsing.rs`; pure eSUN material-filter and source selection
  policy lives in `vendor_lookup_material_scope.rs`, and deterministic
  known-entry reuse and freshness policy lives in `vendor_lookup_cache.rs`;
- `inventory_bambu_batch_modal.tsx` owns camera/image state, effects, timers,
  and modal composition; the state-free batch review surface lives in
  `inventory_bambu_batch_review_panel.tsx`, while pure labels, previews,
  messages, and shared presentation classes live in
  `inventory_bambu_batch_modal_model.ts`;
- Companion `app.css` contains the shared foundation and reusable components,
  while `workspace.css` contains the application shell and workflow layouts.
  Their order in `index.html` is part of the visual contract.

`use_printer_slot_interactions.ts` remains cohesive around stateful slot
operations, permissions, validation, and writes. Pure incoming-weight dialog
preparation and draft discard behavior live in
`printer_slot_weight_interaction_model.ts`. Extract further only when a changed
interaction exposes another small effect boundary that can be tested
independently; do not move code merely to reduce the file length.

## Startup And Storage

`src-tauri/src/main.rs` is application wiring. Database location selection,
schema preparation, recovery snapshots, legacy storage migration, and the
Windows split-location merge live in `src-tauri/src/app_storage.rs`.

Storage changes must preserve these rules:

- inspect an existing database before applying a schema update;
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

When a trusted Live poll fails before any different TLS identity is observed,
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
4. `bambu_live.rs` owns bounded polling and writes MQTT authentication only
   after the exact TLS connection passes the identity gate.
5. `bambu_live_observation.rs` parses payloads and merges partial observations.
6. `bambu_live_matching.rs` evaluates exact RFID and conservative metadata
   candidates without writing inventory.
7. `bambu_live_usage.rs` applies slot and weight/session rules after matching.
8. `bambu_live_persistence.rs` stores the final observation and state-change
   events.
9. `bambu_live_sync.rs` keeps the matching-before-usage orchestration explicit.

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

Large AMS weight discontinuities are rejected by automatic sync. Explicit
acceptance is narrower than a manual scale reading: the authoritative engine
requires an online, MQTT-connected and settled observation, fresh identity and
weight evidence newer than any manual cache clear, the assigned loaded slot,
and one unique exact RFID match. It re-derives the estimate and compares the
expected stored weight inside a `BEGIN IMMEDIATE` transaction, then writes only
the corrected spool weight and assigned status, the reviewed virtual AMS scale,
a weight reading, and correction history. It must not create a print job or
live-usage session for an interval the app did not observe.

Automatic live-weight sync starts its own immediate transaction before reading
the spool and holds it through classification and all related writes. This
serializes it against explicit acceptance and prevents a stale background
decision from overwriting the correction. Observation merging also starts a new
weight-evidence generation when the effective UUID/RFID identity, loaded state,
or identity-bearing spool metadata changes; an earlier roll's percentage or
weight timestamp must never carry into a new exact match.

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
