import assert from "node:assert/strict";
import test from "node:test";

import type { TrustedLanCompanionStatus } from "../lib/tauri_client";
import {
  buildTrustedLanActionErrorMessage,
  buildTrustedLanActionMessage,
  buildTrustedLanConfigMessage,
  buildTrustedLanCompanionModel,
  buildTrustedLanNoPrivateInterfaceMessage,
  buildTrustedLanLoadMessage,
  findNewTrustedLanActiveBrowserIds,
  buildTrustedLanPairedBrowserListModel,
  isTrustedLanNetworkDraftDirty,
  resolveTrustedLanInterfaceAddressDraft,
} from "./settings_companion_model";

function t(_key: string, fallback: string) {
  return fallback;
}

function createTrustedLanStatus(
  overrides: Partial<TrustedLanCompanionStatus> = {},
): TrustedLanCompanionStatus {
  return {
    enabled: false,
    selected_interface_name: null,
    selected_interface_address: null,
    bind_address: null,
    advertised_hostname: null,
    direct_base_url: null,
    base_url: null,
    shell_url: null,
    listen_port: 4278,
    shell_reachable: false,
    health_error: null,
    running: false,
    last_error: null,
    local_name_running: false,
    local_name_error: null,
    api_version: "v1",
    auth_mode: "pairing-session",
    ...overrides,
  };
}

test("buildTrustedLanCompanionModel reports the scaffold as disabled by default", () => {
  const model = buildTrustedLanCompanionModel({
    trustedLanStatus: createTrustedLanStatus(),
    statusLoading: false,
    actionBusy: false,
    t,
  });

  assert.equal(model.enabled, false);
  assert.equal(model.reachable, false);
  assert.equal(model.statusTone, "idle");
  assert.equal(model.statusPillLabel, "Off");
  assert.equal(model.statusLabel, "Disabled by default");
  assert.equal(
    model.statusHint,
    "Trusted-LAN access stays off until you explicitly enable it from the desktop app.",
  );
  assert.equal(model.interfaceValue, "Not selected");
  assert.equal(model.portValue, "4278");
  assert.equal(
    model.portHint,
    "Use a fixed port so pairing links and exact host/origin checks stay predictable.",
  );
  assert.equal(
    model.stableAddressValue,
    "Not available until trusted-LAN mode is enabled",
  );
  assert.equal(
    model.directAddressValue,
    "Not available until trusted-LAN mode is enabled",
  );
  assert.equal(model.localNameWarning, null);
  assert.equal(model.authLabel, "Per-client pairing");
  assert.equal(model.pairActionDisabled, true);
  assert.equal(model.configActionDisabled, false);
});

test("buildTrustedLanCompanionModel formats selected interface and URL details", () => {
  const model = buildTrustedLanCompanionModel({
    trustedLanStatus: createTrustedLanStatus({
      enabled: true,
      running: true,
      shell_reachable: true,
      local_name_running: true,
      selected_interface_name: "Wi-Fi",
      selected_interface_address: "192.168.1.50",
      bind_address: "192.168.1.50:4278",
      advertised_hostname: "filament-manager-a1b2.local",
      direct_base_url: "http://192.168.1.50:4278",
      base_url: "http://filament-manager-a1b2.local:4278",
      shell_url: "http://filament-manager-a1b2.local:4278/companion",
    }),
    statusLoading: false,
    actionBusy: false,
    t,
  });

  assert.equal(model.statusTone, "live");
  assert.equal(model.statusPillLabel, "Live");
  assert.equal(model.statusLabel, "Running");
  assert.equal(
    model.statusHint,
    "Trusted-LAN companion is listening on the selected private interface.",
  );
  assert.equal(model.interfaceValue, "Wi-Fi");
  assert.equal(model.interfaceHint, "192.168.1.50:4278");
  assert.equal(
    model.stableAddressValue,
    "http://filament-manager-a1b2.local:4278/companion",
  );
  assert.equal(model.directAddressValue, "http://192.168.1.50:4278");
  assert.equal(
    model.stableAddressHint,
    "Use this exact address for pairing and permanent QR links on your trusted network.",
  );
  assert.equal(model.pairActionDisabled, false);
});

test("buildTrustedLanCompanionModel keeps the live status visible while refreshing", () => {
  const loadingModel = buildTrustedLanCompanionModel({
    trustedLanStatus: createTrustedLanStatus({
      enabled: true,
      running: true,
      shell_reachable: true,
      local_name_running: true,
      shell_url: "http://filament-manager-a1b2.local:4278/companion",
    }),
    statusLoading: true,
    actionBusy: false,
    t,
  });
  const busyModel = buildTrustedLanCompanionModel({
    trustedLanStatus: createTrustedLanStatus({
      enabled: true,
      running: true,
      shell_reachable: true,
      local_name_running: true,
      shell_url: "http://filament-manager-a1b2.local:4278/companion",
    }),
    statusLoading: false,
    actionBusy: true,
    t,
  });

  assert.equal(loadingModel.statusTone, "live");
  assert.equal(loadingModel.statusPillLabel, "Live");
  assert.equal(loadingModel.statusLabel, "Running");
  assert.equal(loadingModel.pairActionDisabled, true);
  assert.equal(loadingModel.configActionDisabled, true);
  assert.equal(busyModel.pairActionDisabled, true);
  assert.equal(busyModel.configActionDisabled, true);
});

test("buildTrustedLanCompanionModel shows starting while enabled server health is still settling", () => {
  const model = buildTrustedLanCompanionModel({
    trustedLanStatus: createTrustedLanStatus({
      enabled: true,
      running: true,
      shell_reachable: false,
      shell_url: "http://192.168.1.50:4278/companion",
    }),
    statusLoading: true,
    actionBusy: false,
    t,
  });

  assert.equal(model.statusTone, "warn");
  assert.equal(model.statusPillLabel, "Checking");
  assert.equal(model.statusLabel, "Starting...");
});

test("buildTrustedLanCompanionModel blocks pairing when the stable local name is unavailable", () => {
  const model = buildTrustedLanCompanionModel({
    trustedLanStatus: createTrustedLanStatus({
      enabled: true,
      running: true,
      shell_reachable: true,
      advertised_hostname: "filament-manager-a1b2.local",
      direct_base_url: "http://192.168.1.50:4278",
      local_name_running: false,
      local_name_error: "The local name conflicts with another device.",
    }),
    statusLoading: false,
    actionBusy: false,
    t,
  });

  assert.equal(model.reachable, false);
  assert.equal(model.statusTone, "warn");
  assert.equal(model.statusPillLabel, "Check");
  assert.equal(model.statusLabel, "Stable local address unavailable");
  assert.equal(
    model.statusHint,
    "The web app is running on its current IP, but pairing and permanent QR links stay disabled until the stable local address is available. The local name conflicts with another device.",
  );
  assert.equal(
    model.localNameWarning,
    "The web app is running on its current IP, but pairing and permanent QR links stay disabled until the stable local address is available. The local name conflicts with another device.",
  );
  assert.equal(
    model.stableAddressValue,
    "Unavailable until the stable local name is running",
  );
  assert.equal(model.stableAddressHint, model.statusHint);
  assert.doesNotMatch(model.stableAddressHint, /mode stays disabled/);
  assert.equal(model.directAddressValue, "http://192.168.1.50:4278");
  assert.equal(model.pairActionDisabled, true);
});

test("buildTrustedLanCompanionModel still shows loading when no status snapshot exists yet", () => {
  const model = buildTrustedLanCompanionModel({
    trustedLanStatus: null,
    statusLoading: true,
    actionBusy: false,
    t,
  });

  assert.equal(model.statusTone, "idle");
  assert.equal(model.statusPillLabel, "Checking");
  assert.equal(model.statusLabel, "Loading...");
});

test("buildTrustedLanCompanionModel marks enabled but unreachable servers as warn", () => {
  const model = buildTrustedLanCompanionModel({
    trustedLanStatus: createTrustedLanStatus({
      enabled: true,
      running: true,
      shell_reachable: false,
    }),
    statusLoading: false,
    actionBusy: false,
    t,
  });

  assert.equal(model.statusTone, "warn");
  assert.equal(model.statusPillLabel, "Check");
  assert.equal(model.statusLabel, "Not responding");
});

test("resolveTrustedLanInterfaceAddressDraft prefers the saved trusted-LAN interface", () => {
  const draft = resolveTrustedLanInterfaceAddressDraft(
    createTrustedLanStatus({
      selected_interface_address: "192.168.1.50",
    }),
    [
      {
        name: "Ethernet",
        address: "192.168.1.40",
        label: "Ethernet (192.168.1.40)",
      },
    ],
  );

  assert.equal(draft, "192.168.1.50");
});

test("resolveTrustedLanInterfaceAddressDraft falls back to the first detected interface", () => {
  const draft = resolveTrustedLanInterfaceAddressDraft(createTrustedLanStatus(), [
    {
      name: "Wi-Fi",
      address: "192.168.1.25",
      label: "Wi-Fi (192.168.1.25)",
    },
    {
      name: "Ethernet",
      address: "192.168.1.30",
      label: "Ethernet (192.168.1.30)",
    },
  ]);

  assert.equal(draft, "192.168.1.25");
});

test("resolveTrustedLanInterfaceAddressDraft stays empty when no LAN interface is available", () => {
  const draft = resolveTrustedLanInterfaceAddressDraft(createTrustedLanStatus(), []);

  assert.equal(draft, "");
});

test("isTrustedLanNetworkDraftDirty compares selected interface and parsed port", () => {
  const status = createTrustedLanStatus({
    listen_port: 4278,
    selected_interface_address: "192.168.1.50",
  });

  assert.equal(
    isTrustedLanNetworkDraftDirty({
      interfaceAddressDraft: "192.168.1.50",
      portDraft: "4278",
      trustedLanStatus: status,
    }),
    false,
  );
  assert.equal(
    isTrustedLanNetworkDraftDirty({
      interfaceAddressDraft: "192.168.1.51",
      portDraft: "4278",
      trustedLanStatus: status,
    }),
    true,
  );
  assert.equal(
    isTrustedLanNetworkDraftDirty({
      interfaceAddressDraft: "192.168.1.50",
      portDraft: "5000",
      trustedLanStatus: status,
    }),
    true,
  );
  assert.equal(
    isTrustedLanNetworkDraftDirty({
      interfaceAddressDraft: "",
      portDraft: "invalid",
      trustedLanStatus: null,
    }),
    false,
  );
});

test("buildTrustedLanPairedBrowserListModel keeps active browsers first and human-readable", () => {
  const model = buildTrustedLanPairedBrowserListModel({
    browsers: [
      {
        id: "revoked-browser",
        desktop: { app_version: "0.50.0", build_number: "400", build_kind: "test" },
        display_name: "Workshop iPad",
        paired_at: "2026-03-28T17:30:00.000Z",
        last_seen_at: "2026-03-28T18:30:00.000Z",
        last_origin: "http://192.168.1.25:4278",
        revoked_at: "2026-03-28T18:45:00.000Z",
      },
      {
        id: "active-recent",
        display_name: "Kitchen Phone",
        paired_at: "2026-03-28T18:00:00.000Z",
        last_seen_at: "2026-03-28T19:59:00.000Z",
        last_origin: "http://192.168.1.25:4278/companion",
        revoked_at: null,
      },
      {
        id: "active-new",
        desktop: { app_version: "0.50.0", build_number: "500", build_kind: "release" },
        display_name: "MacBook Air",
        paired_at: "2026-03-28T19:20:00.000Z",
        last_seen_at: null,
        last_origin: null,
        revoked_at: null,
      },
    ],
    locale: "en",
    t,
    nowMs: Date.parse("2026-03-28T20:00:00.000Z"),
  });

  assert.deepEqual(
    model.activeRows.map((row) => row.id),
    ["active-recent", "active-new"],
  );
  assert.deepEqual(
    model.revokedRows.map((row) => row.id),
    ["revoked-browser"],
  );
  assert.equal(model.activeRows[0]?.activityLabel, "Last seen 1 min. ago");
  assert.equal(model.activeRows[0]?.statusLabel, "Recently active");
  assert.equal(model.activeRows[0]?.statusTone, "live");
  assert.equal(model.activeRows[0]?.activityDateTime, "2026-03-28T19:59:00.000Z");
  assert.equal(model.activeRows[0]?.originLabel, "192.168.1.25:4278");
  assert.equal(model.activeRows[1]?.activityLabel, "Waiting for first renewal");
  assert.equal(model.activeRows[1]?.statusLabel, "Authorized");
  assert.equal(model.activeRows[1]?.statusTone, "idle");
  assert.equal(model.activeRows[1]?.initials, "MA");
  assert.deepEqual(model.activeRows[1]?.desktop, { version: "0.50.0", build: "500", kind: "release" });
  assert.equal(model.revokedRows[0]?.desktop, undefined);
  assert.equal(model.activeRows[1]?.pairedDateTime, "2026-03-28T19:20:00.000Z");
  assert.equal(model.revokedRows[0]?.statusLabel, "Revoked");
  assert.match(model.revokedRows[0]?.activityLabel ?? "", /^Revoked /);
});

test("buildTrustedLanPairedBrowserListModel uses Norwegian relative wording and fallback initials", () => {
  const model = buildTrustedLanPairedBrowserListModel({
    browsers: [
      {
        id: "unnamed",
        display_name: " ",
        paired_at: "2026-03-28T18:00:00.000Z",
        last_seen_at: "2026-03-28T19:55:00.000Z",
        last_origin: "192.168.1.25:4278",
        revoked_at: null,
      },
    ],
    locale: "nb",
    t,
    nowMs: Date.parse("2026-03-28T20:00:00.000Z"),
  });

  assert.equal(model.activeRows[0]?.displayName, "Paired client");
  assert.equal(model.activeRows[0]?.initials, "PC");
  assert.equal(model.activeRows[0]?.activityLabel, "Last seen for 5 min siden");
  assert.equal(model.activeRows[0]?.originLabel, "192.168.1.25:4278");
});

test("authorized clients are only marked recently active after a recent renewal", () => {
  const model = buildTrustedLanPairedBrowserListModel({
    browsers: [
      {
        id: "stale-authorized",
        display_name: "Old iPhone",
        paired_at: "2026-03-20T10:00:00.000Z",
        last_seen_at: "2026-03-26T20:00:00.000Z",
        last_origin: "192.168.1.25:4278",
        revoked_at: null,
      },
    ],
    locale: "en",
    t,
    nowMs: Date.parse("2026-03-28T20:00:00.000Z"),
  });

  assert.equal(model.activeRows[0]?.statusLabel, "Authorized");
  assert.equal(model.activeRows[0]?.statusTone, "idle");
  assert.equal(model.activeRows[0]?.activityLabel, "Last seen 2 days ago");
});

test("findNewTrustedLanActiveBrowserIds detects newly paired browsers only", () => {
  const ids = findNewTrustedLanActiveBrowserIds(
    [
      {
        id: "existing-active",
        display_name: "Existing",
        paired_at: "2026-03-28T18:00:00.000Z",
        last_seen_at: "2026-03-28T19:00:00.000Z",
        last_origin: "http://192.168.1.25:4278",
        revoked_at: null,
      },
      {
        id: "already-revoked",
        display_name: "Old device",
        paired_at: "2026-03-28T16:00:00.000Z",
        last_seen_at: "2026-03-28T17:00:00.000Z",
        last_origin: "http://192.168.1.25:4278",
        revoked_at: "2026-03-28T17:30:00.000Z",
      },
    ],
    [
      {
        id: "existing-active",
        display_name: "Existing",
        paired_at: "2026-03-28T18:00:00.000Z",
        last_seen_at: "2026-03-28T20:00:00.000Z",
        last_origin: "http://192.168.1.25:4278",
        revoked_at: null,
      },
      {
        id: "new-active",
        display_name: "Kitchen phone",
        paired_at: "2026-03-28T20:00:00.000Z",
        last_seen_at: null,
        last_origin: null,
        revoked_at: null,
      },
      {
        id: "already-revoked",
        display_name: "Old device",
        paired_at: "2026-03-28T16:00:00.000Z",
        last_seen_at: "2026-03-28T17:00:00.000Z",
        last_origin: "http://192.168.1.25:4278",
        revoked_at: "2026-03-28T17:30:00.000Z",
      },
    ],
  );

  assert.deepEqual(ids, ["new-active"]);
});

test("buildTrustedLanActionMessage returns stable action feedback copy", () => {
  const labels = {
    allBrowsersRevoked: "All trusted-LAN browsers revoked.",
    browserRevoked: "Trusted-LAN browser revoked.",
    pairingCopied: "Trusted-LAN pairing link copied.",
    pairingCreated: "Trusted-LAN pairing link created and copied.",
  };

  assert.equal(buildTrustedLanActionMessage("pairingCreated", labels), labels.pairingCreated);
  assert.equal(buildTrustedLanActionMessage("pairingCopied", labels), labels.pairingCopied);
  assert.equal(buildTrustedLanActionMessage("browserRevoked", labels), labels.browserRevoked);
  assert.equal(
    buildTrustedLanActionMessage("allBrowsersRevoked", labels),
    labels.allBrowsersRevoked,
  );
});

test("buildTrustedLanConfigMessage returns stable configuration feedback copy", () => {
  const labels = {
    disabled: "Web app server turned off.",
    enabled: "Web app server turned on.",
    enabledPending: "Web app server is starting. Refresh status if it takes a moment.",
    networkSaved: "Web app network settings saved.",
    saveFailed: "Failed to save trusted-LAN companion settings.",
    starting: "Starting web app server...",
  };

  assert.equal(buildTrustedLanConfigMessage("enabled", labels), labels.enabled);
  assert.equal(buildTrustedLanConfigMessage("disabled", labels), labels.disabled);
  assert.equal(buildTrustedLanConfigMessage("networkSaved", labels), labels.networkSaved);
  assert.equal(buildTrustedLanConfigMessage("starting", labels), labels.starting);
  assert.equal(buildTrustedLanConfigMessage("enabledPending", labels), labels.enabledPending);
  assert.equal(buildTrustedLanConfigMessage("saveFailed", labels), labels.saveFailed);
});

test("buildTrustedLanActionErrorMessage returns stable action fallback copy", () => {
  const labels = {
    copyPairingFailed: "Failed to copy the trusted-LAN pairing link.",
    createPairingFailed: "Failed to create a trusted-LAN pairing link.",
    revokeAllBrowsersFailed: "Failed to revoke trusted-LAN browsers.",
    changeBrowserAccessFailed: "Failed to change the client's access.",
    revokeBrowserFailed: "Failed to revoke the trusted-LAN browser.",
  };

  assert.equal(
    buildTrustedLanActionErrorMessage("createPairingFailed", labels),
    labels.createPairingFailed,
  );
  assert.equal(
    buildTrustedLanActionErrorMessage("copyPairingFailed", labels),
    labels.copyPairingFailed,
  );
  assert.equal(
    buildTrustedLanActionErrorMessage("revokeBrowserFailed", labels),
    labels.revokeBrowserFailed,
  );
  assert.equal(
    buildTrustedLanActionErrorMessage("revokeAllBrowsersFailed", labels),
    labels.revokeAllBrowsersFailed,
  );
});

test("buildTrustedLanLoadMessage returns stable load and refresh copy", () => {
  const labels = {
    loadCompanionFailed: "Failed to load trusted-LAN companion status.",
    newBrowserPaired: "New paired browser connected.",
    refreshBrowsersFailed: "Failed to refresh paired browsers.",
  };

  assert.equal(
    buildTrustedLanLoadMessage("loadCompanionFailed", labels),
    labels.loadCompanionFailed,
  );
  assert.equal(buildTrustedLanLoadMessage("newBrowserPaired", labels), labels.newBrowserPaired);
  assert.equal(
    buildTrustedLanLoadMessage("refreshBrowsersFailed", labels),
    labels.refreshBrowsersFailed,
  );
});

test("buildTrustedLanNoPrivateInterfaceMessage returns stable validation copy", () => {
  assert.equal(
    buildTrustedLanNoPrivateInterfaceMessage({
      noPrivateInterface: "Pick a private interface before turning on the web app server.",
    }),
    "Pick a private interface before turning on the web app server.",
  );
});
