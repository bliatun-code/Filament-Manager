import assert from "node:assert/strict";
import test from "node:test";

import type { LibrarySyncSettings } from "../lib/tauri_client";
import { saveLibraryDeviceName, saveLibraryLowStockPolicy, saveLibrarySyncSettings } from "../lib/tauri_library_settings_client";
import {
  isLibrarySyncDeviceNameDirty,
} from "./settings_library_device_name";

function clientSettings(): LibrarySyncSettings {
  return {
    mode: "CLIENT",
    device_name: "Workshop Mac",
    target_generation: 3,
    library_id: "library-1",
    host_base_url: "http://host.local",
    host_device_name: "Main host",
    client_auth_paired: true,
    client_auth_paired_at: "2026-07-01T12:00:00Z",
    client_auth_expires_at: "2026-08-01T12:00:00Z",
  };
}

test("preference and role writes do not serialize the offline inventory", async () => {
  const calls: { command: string; payload: unknown }[] = [];
  const previous = globalThis.window;
  globalThis.window = { __TAURI__: { invoke: async (command: string, payload: unknown) => {
    calls.push({command, payload});
    return "Workshop iMac";
  } } } as unknown as Window & typeof globalThis;
  try {
    const policy = { default_threshold_g: 200, material_overrides: [] };
    for (const count of [0, 10_000]) {
      const settings = {...clientSettings(), low_stock_policy: policy,
        cached_spools: { captured_at: "now", rows: Array.from({length: count}, () => ({id:"offline"})) }} as LibrarySyncSettings;
      await saveLibraryDeviceName(settings, "Workshop iMac");
      await saveLibraryLowStockPolicy({...settings, mode:"HOST", host_base_url:null}, {...policy, default_threshold_g:250});
      await saveLibrarySyncSettings({...settings, mode:"HOST", host_base_url:null}, settings);
    }
    assert.deepEqual(calls.slice(0,3), calls.slice(3));
    assert.deepEqual(calls[0], {command:"save_library_device_name", payload:{
      review:{mode:"CLIENT", library_id:"library-1", target_generation:3, host_base_url:"http://host.local"},
      expected:"Workshop Mac", name:"Workshop iMac",
    }});
    assert.ok(!JSON.stringify(calls).includes("cached_spools"));
  } finally {
    globalThis.window = previous;
  }
});

test("device-name dirty state compares the draft with persisted settings", () => {
  const current = clientSettings();

  assert.equal(isLibrarySyncDeviceNameDirty(null, "Workshop Mac"), false);
  assert.equal(isLibrarySyncDeviceNameDirty(current, "Workshop Mac"), false);
  assert.equal(isLibrarySyncDeviceNameDirty(current, "Workshop iMac"), true);
});

test("preferences require a known role and generation", () => {
  assert.throws(() => saveLibraryDeviceName({...clientSettings(), mode:"UNKNOWN"}, "Desk"), /identity/);
  assert.throws(() => saveLibraryDeviceName({...clientSettings(), target_generation:undefined}, "Desk"), /identity/);
});
