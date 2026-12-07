import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const appSource = readFileSync(
  new URL("../App.tsx", import.meta.url),
  "utf8",
);
const dashboardDataSource = readFileSync(
  new URL("../lib/dashboard_data_source.ts", import.meta.url),
  "utf8",
);
const dashboardHookSource = readFileSync(
  new URL("./use_dashboard_page_data.ts", import.meta.url),
  "utf8",
);
const inventoryDataHookSource = readFileSync(
  new URL("../lib/use_inventory_page_data.ts", import.meta.url),
  "utf8",
);
const printerDataHookSource = readFileSync(
  new URL("./use_printer_page_data.ts", import.meta.url),
  "utf8",
);
const hostClientSource = readFileSync(
  new URL(
    "../../../src-tauri/src/library_sync_host_client.rs",
    import.meta.url,
  ),
  "utf8",
);
const hostValidationSource = readFileSync(
  new URL(
    "../../../src-tauri/src/library_sync_validation_commands.rs",
    import.meta.url,
  ),
  "utf8",
);
const hostCatalogBatchSource = readFileSync(
  new URL(
    "../../../src-tauri/src/library_sync_catalog_batch_commands.rs",
    import.meta.url,
  ),
  "utf8",
);

const pageModules = [
  "dashboard",
  "inventory",
  "printers",
  "settings",
  "statistics",
] as const;

function rustFunctionSource(
  source: string,
  name: string,
  nextName?: string,
): string {
  const start = source.indexOf(`fn ${name}`);
  const end = nextName
    ? source.indexOf(`fn ${nextName}`, start + 1)
    : source.length;
  assert.notEqual(start, -1, `missing Rust function ${name}`);
  if (nextName) {
    assert.notEqual(end, -1, `missing Rust function ${nextName}`);
  }
  return source.slice(start, end);
}

test("cold startup and first navigation keep every page behind a lazy chunk", () => {
  for (const page of pageModules) {
    assert.match(
      appSource,
      new RegExp(
        `const\\s+\\w+Page\\s*=\\s*lazy\\(\\(\\)\\s*=>\\s*import\\("\\./pages/${page}"\\)\\)`,
      ),
      `${page} must remain lazy-loaded`,
    );
    assert.doesNotMatch(
      appSource,
      new RegExp(`^import\\s+\\w+Page\\s+from\\s+"\\./pages/${page}";`, "m"),
      `${page} must not move into the cold-start chunk`,
    );
  }
  const inventorySource = readFileSync(new URL("./inventory.tsx", import.meta.url), "utf8");
  assert.match(inventorySource, /const LoansPage = lazy\(\(\) => import\("\.\/loans"\)\)/);
  const navigationStart = appSource.indexOf("const navigateToPage =");
  const settingsNavigationStart = appSource.indexOf(
    "const openSettingsTab =",
    navigationStart,
  );
  assert.notEqual(navigationStart, -1);
  assert.notEqual(settingsNavigationStart, -1);
  const navigation = appSource.slice(
    navigationStart,
    settingsNavigationStart,
  );
  assert.match(
    navigation,
    /startTransition\(\(\) => \{[\s\S]*setActivePage\(targetPage\);[\s\S]*\}\);/,
  );
  assert.doesNotMatch(navigation, /\bsetTimeout\s*\(/);
  assert.doesNotMatch(navigation, /\b(?:sleep|delay|wait)\s*\(/i);
});

test("dashboard startup has no artificial wait and keeps independent reads concurrent", () => {
  const loaderStart = dashboardDataSource.indexOf(
    "export async function loadDashboardData",
  );
  assert.notEqual(loaderStart, -1);
  const loader = dashboardDataSource.slice(loaderStart);

  assert.doesNotMatch(loader, /\bsetTimeout\s*\(/);
  assert.doesNotMatch(loader, /\b(?:sleep|delay|wait)\s*\(/i);
  assert.match(
    loader,
    /const \[syncSettings, trustedLan\] = await Promise\.all\(\[/,
  );
  assert.match(
    loader,
    /await Promise\.allSettled\(\[\s*stockSnapshot,\s*(?:\/\/[^\n]*\s*)?stockSnapshot\.then\(/,
  );
  assert.doesNotMatch(loader, /\bvalidateHost\(/);
  assert.match(
    loader,
    /const \[\{ overview, stock \}, printers, loans, wishlist, printerSettings\] =\s*await Promise\.all\(\[/,
  );
  assert.ok(
    loader.indexOf("if (clientMode)") < loader.indexOf("loadPrinterSettings().catch"),
    "Host-only printer settings must not be read until Client mode has returned",
  );
  assert.doesNotMatch(loader, /fetchHostConsumption|listLocalTopMaterials/);
});

test("dashboard navigation restores its last-good view before background I/O", () => {
  const snapshotRead = dashboardHookSource.indexOf(
    "readDashboardPageSnapshot(locale)",
  );
  const refreshEffect = dashboardHookSource.indexOf(
    "const performDashboardRefresh = useCallback",
  );

  assert.notEqual(snapshotRead, -1);
  assert.notEqual(refreshEffect, -1);
  assert.ok(snapshotRead < refreshEffect);
  assert.match(
    dashboardHookSource,
    /usePageRefreshState\(tauri, initialSnapshot !== null\)/,
  );
  assert.match(
    dashboardHookSource,
    /\(\) => initialSnapshot\?\.stats \?\? createDefaultStats\(t, locale\)/,
  );
  assert.match(
    dashboardHookSource,
    /previousClientHostConnectionState:\s*clientHostConnectionStateRef\.current/,
  );
  assert.match(
    dashboardHookSource,
    /clientHostConnectionObservation === "checking"[\s\S]*settings\.librarySyncRefreshingSnapshot/,
  );
  assert.match(
    dashboardHookSource,
    /isDashboardHostFailureInGrace\([\s\S]*completeRefresh\(\);[\s\S]*succeeded: false/,
  );
});

test("inventory page refresh does not serialize independent page reads", () => {
  const refreshStart = inventoryDataHookSource.indexOf(
    "const refreshInventoryData = useCallback",
  );
  assert.notEqual(refreshStart, -1);
  const refreshSource = inventoryDataHookSource.slice(refreshStart);

  assert.match(
    refreshSource,
    /const refreshes = purchasesOnly \? \[reloadWishlist\(reportResult, true\)\] : \[\s*reloadSpools\(reportResult, onStockLoaded, requestCards\),\s*reloadWishlist\(reportResult\),\s*reloadActiveLoans\(reportResult\),\s*reloadPrinterOverview\(reportResult\),\s*\];/,
  );
  assert.doesNotMatch(refreshSource, /reloadCatalog\(reportResult\)/);
  assert.match(refreshSource, /await Promise\.all\(refreshes\)/);
  assert.doesNotMatch(refreshSource, /\bsetTimeout\s*\(/);
});

test("printer reloads discard stale library targets without dropping the replacement", () => {
  assert.match(printerDataHookSource, /const reloadRequestRef = useRef\(0\)/);
  assert.match(printerDataHookSource, /const dataSourceIdentity = \[/);
  assert.match(
    printerDataHookSource,
    /const loaded = await loadPrinterPageData\([\s\S]*?if \(!requestIsCurrent\(\)\) \{\s*return \{ succeeded: false, revisionPollComplete: false \};/,
  );
  assert.match(
    printerDataHookSource,
    /reloadRequestRef\.current \+= 1;[\s\S]*?setPrinters\(\[\]\);[\s\S]*?void reloadData\(\)/,
  );
  assert.doesNotMatch(printerDataHookSource, /reloadInFlightRef/);
});

test("Host reads and auth stay bounded while non-idempotent mutations wait for a definitive result", () => {
  const validation = rustFunctionSource(
    hostValidationSource,
    "validate_library_sync_host",
  );
  assert.match(
    validation,
    /request_library_sync_health\([\s\S]*Duration::from_millis\(900\)/,
    "host validation must remain bounded to 0.9 seconds",
  );
  assert.match(
    hostClientSource,
    /fn library_sync_http_client_builder[\s\S]*\.timeout\(timeout\)/,
    "all host requests must apply their supplied timeout",
  );
  assert.match(
    hostClientSource,
    /const LIBRARY_SYNC_REQUEST_TIMEOUT: Duration = Duration::from_millis\(2500\)/,
    "standard host requests must remain bounded to 2.5 seconds",
  );
  assert.match(
    hostClientSource,
    /const LIBRARY_SYNC_AUTH_REQUEST_TIMEOUT: Duration = Duration::from_secs\(30\)/,
    "pairing and session renewal must preserve the previous finite credential-gate deadline",
  );
  assert.match(
    rustFunctionSource(
      hostClientSource,
      "send_library_sync_auth_request",
      "send_library_sync_auth_request_with_timeout",
    ),
    /send_library_sync_auth_request_with_timeout\([\s\S]*LIBRARY_SYNC_AUTH_REQUEST_TIMEOUT/,
    "the production auth wrapper must forward the finite credential-gate deadline",
  );

  assert.match(
    rustFunctionSource(
      hostClientSource,
      "get_library_sync_host_json_authenticated_for_target",
      "read_authenticated_host_json",
    ),
    /read_authenticated_host_json\([\s\S]*?LIBRARY_SYNC_REQUEST_TIMEOUT,/,
    "standard authenticated reads must remain bounded to 2.5 seconds",
  );
  assert.match(
    rustFunctionSource(hostClientSource, "read_authenticated_host_json", "post_library_sync_host_write_json"),
    /send_verified_library_sync_request\([\s\S]*?Some\(timeout\)/,
    "the shared reader must apply its caller's finite deadline",
  );
  const media = readFileSync(new URL("../../../src-tauri/src/printer_media_commands.rs", import.meta.url), "utf8");
  assert.match(
    rustFunctionSource(media, "get_printer_media"),
    /read_authenticated_host_json\([\s\S]*?Duration::from_secs\(30\),\s*Some\(/,
    "printer images must have both a finite acquisition deadline and a response size limit",
  );

  for (const [name, nextName] of [
    ["pair_library_sync_host_session", "renew_library_sync_host_session"],
    ["renew_library_sync_host_session", "load_library_sync_device_token"],
  ] as const) {
    const source = rustFunctionSource(hostClientSource, name, nextName);
    assert.match(
      source,
      /send_library_sync_auth_request/,
      `${name} must use the finite authentication deadline`,
    );
    assert.doesNotMatch(
      source,
      /send_verified_library_sync_request\([\s\S]*?None/,
      `${name} must not retain the credential gate without a response deadline`,
    );
  }

  const writeSource = rustFunctionSource(
    hostClientSource,
    "post_library_sync_host_write_json",
    "perform_library_sync_host_write",
  );
  assert.match(
    writeSource,
    /send_verified_library_sync_request\(\s*peer,\s*timeout,/,
    "business writes must send to the verified peer with only the caller's optional deadline",
  );
  assert.doesNotMatch(
    writeSource,
    /LIBRARY_SYNC_REQUEST_TIMEOUT|LIBRARY_SYNC_AUTH_REQUEST_TIMEOUT/,
    "the shared write transport must not impose a read or auth deadline on business writes",
  );
  assert.match(
    rustFunctionSource(
      hostClientSource,
      "perform_library_sync_host_write_and_parse",
      "perform_library_sync_host_write_and_parse_for_target",
    ),
    /perform_library_sync_host_write_and_parse_for_target\(\s*state, path, payload, target, None[,)]/,
    "legacy non-idempotent writes must preserve their definitive-result contract without a timeout",
  );
  assert.match(
    hostCatalogBatchSource,
    /perform_library_sync_host_write_and_parse_for_target\([\s\S]*?"\/api\/v1\/spools\/catalog-batch"[\s\S]*?Some\(std::time::Duration::from_secs\(30\)\)/,
    "the idempotent catalog batch explicitly opts into a finite deadline so its same-ID request can be recovered",
  );
});
