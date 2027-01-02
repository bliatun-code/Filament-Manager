import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createVisualQaFixture } from "../../../scripts/create-visual-qa-fixture.mjs";
import { buildUiBrowserPerformanceFixture, resolveUiBrowserPerformanceInvoke } from "../../../scripts/ui-browser-performance-probe.mjs";
import { createUiViteServer, installTauriFixtureBridge } from "../../../scripts/run-data-backed-accessibility.mjs";
import { cleanupVisualQaDatabase } from "../../../scripts/visual-qa-db.mjs";
import { datedFileName } from "../lib/download_file";
import type { BackupManagement, BackupOperation } from "../lib/tauri_automatic_backup_client";

test("Dashboard and library status manage only the selected authority's automatic backups", async t => {
  const generated = createVisualQaFixture();
  t.after(() => cleanupVisualQaDatabase(generated.outputPath));
  const fixture = buildUiBrowserPerformanceFixture(generated.outputPath);
  const server = await createUiViteServer({ configFile: resolve("ui/vite.config.ts"), root: resolve("ui"),
    logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  t.after(() => server.close());
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const id = fixture.librarySyncSettings.library_id;
  const host = "http://workshop.local:4278";
  const code = "8C8D31D02A";
  const last = Math.floor(Date.now() / 1000) - 3600;
  const folder = "F:\\QA\\Workshop backups";
  const copy = { id: "a".repeat(64), at: last, size: 32 * 1024 ** 2, available: true };
  const page = await browser.newPage({ viewport: { width: 1220, height: 880 } });
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const policy: BackupManagement = {
    revision: "1", enabled: true, active: "disk", failed: true,
    folders: [
      { id: "disk", path: folder, free: 128 * 1024 ** 3, copies: [copy, { ...copy, id: "b".repeat(64), available: false, at: last - 86400 }] },
      { id: "other", path: "E:\\" + "Long-folder-name-".repeat(7), free: null, copies: [] },
    ],
    devices: [],
  };
  let client = true;
  let allowed = false;
  let connected = true;
  let supported = true;
  let uncertain = false;
  const writes: BackupOperation[] = [];
  const targets: unknown[] = [];
  const configure = () => Object.assign(fixture.librarySyncSettings, {
    mode: client ? "CLIENT" : "HOST", library_id: id, host_base_url: client ? host : null, target_generation: client ? 12 : 14,
    host_device_name: "Workshop", device_name: client ? "Studio" : "Workshop", client_auth_paired: client,
    client_auth_paired_at: "2026-12-05T10:11:12Z", client_auth_expires_at: "2099-12-19T10:11:12Z",
    last_checked_at: "2026-12-15T03:00:00Z",
  });
  configure();
  const snapshot = {
    inventory: fixture.overview, total_spools: 4, in_use: 2, low_stock: 1, active_loans: 0, printers: 1,
    library_id: id, device_name: "Workshop", sync_mode: "HOST", captured_at: "2026-12-15T03:00:00Z",
    app_version: "0.54.0", build_number: "2026121401",
  };
  await installTauriFixtureBridge(page, fixture, [], (data, command, payload) => {
    const args = payload as { target: unknown; request: { action: "status" } | (BackupOperation & { revision: string }); id: string; download: boolean };
    switch (command) {
      case "get_app_version": return "0.54.0";
      case "get_app_build_info": return { build_number: "2026121401", build_kind: "test" };
      case "get_library_sync_settings": return { ...fixture.librarySyncSettings, cached_snapshot: client ? snapshot : null };
      case "fetch_library_sync_snapshot": return snapshot;
      case "fetch_library_sync_printer_overview": return data.printerRows;
      case "fetch_library_sync_printer_settings": return data.printerSettings;
      case "fetch_library_sync_spool_snapshot": return { rows: data.spoolRows, captured_at: snapshot.captured_at };
      case "fetch_library_sync_active_loans": return { rows: [], captured_at: snapshot.captured_at };
      case "fetch_library_sync_wishlist_items": return [];
      case "validate_library_sync_host": return {
        base_url: host, library_id: id, device_name: "Workshop", sync_mode: "HOST", app_version: "0.54.0", api_version: "1",
        build_number: "2026121401", build_kind: "test", target_generation: 12,
        capabilities: ["library-overview-v1", ...(supported ? ["backup-management-v1"] : [])],
        reachable: connected, ok: connected, pairing_checked: true, pairing_valid: true, matches_library_id: true, message: "Connected",
      };
      case "get_library_overview": return {
        library_id: id, mode: "HOST", counts: { projects: 3, photos: 1, originals: 2, plates: 4, printers: 2 },
        backup: { enabled: policy.enabled, failed: policy.failed, last: copy.at },
      };
      case "manage_automatic_backup": {
        targets.push(args.target);
        const action = args.request;
        if (action.action !== "status") {
          if (action.revision !== policy.revision) throw new Error("stale policy");
          writes.push(action);
          if (uncertain) throw new Error("BACKUP_UNCONFIRMED");
          policy.revision += "a";
          if (action.action === "change") {
            policy.enabled = action.command.op !== "disable";
            policy.failed = false;
            if (action.command.op === "enable") {
              policy.active = action.command.destination;
              policy.folders.find(folder => folder.id === policy.active)?.copies.unshift(copy);
            }
          } else if (action.edit.op === "permission") {
            allowed = action.edit.allow;
          }
        }
        const devices = client ? [] : [{ id: "mac", code, allowed, name: "Studio" }];
        return { library: id, device_code: client ? code : null, management: client && !allowed ? null : { ...policy, devices } };
      }
      case "inspect_automatic_backup":
        targets.push(args.target);
        return { library: id, id: args.id, content: args.download ? '{"test":true}' : null };
      case "project_library_exchange": return { rows: [], more: false, revisions: {}, trash_supported: true };
      default: return resolveUiBrowserPerformanceInvoke(data, command, payload);
    }
  });
  const overview = page.locator(".library-overview");
  const panel = overview.locator("section");
  const click = (name: string) => overview.getByRole("button", { name, exact: true }).click();
  const alert = page.getByText(/Automatisk sikkerhetskopiering mislyktes/).first();
  await page.goto(origin + "/?bfm_locale=nb");
  await alert.waitFor();
  await page.getByRole("button", { name: "Bibliotekstatus", exact: true }).click();
  await click("Administrer sikkerhetskopier");
  await panel.getByText(code).waitFor();
  assert.equal(await panel.getByRole("combobox").count(), 0);
  assert.equal(await panel.getByText(folder).count(), 0);
  allowed = true;
  await click("Oppdater status");
  await panel.getByText(/Ledig plass/).waitFor();
  assert.equal(await panel.getByRole("combobox").inputValue(), "disk");
  assert.equal(await panel.getByRole("textbox").count(), 0);
  assert.equal(await panel.getByText("Klienttilgang til sikkerhetskopier").count(), 0);
  await panel.getByText(/Lagrede sikkerhetskopier/).click();
  await panel.getByText("Filen mangler eller er endret").waitFor();
  await click("Valider sikkerhetskopi");
  await panel.getByText("Validering av sikkerhetskopi fullført.").waitFor();
  const pending = page.waitForEvent("download");
  await click("Last ned kopi");
  const download = await pending;
  assert.equal(download.suggestedFilename(), datedFileName("filament-manager-backup", "json", new Date(last * 1000)));
  assert.equal(await readFile(await download.path(), "utf8"), '{"test":true}');
  await click("Ta sikkerhetskopi nå");
  await panel.getByText("Sikkerhetskopien er opprettet og kontrollert.").waitFor();
  assert.equal(await alert.count(), 0);
  await page.setViewportSize({ width: 360, height: 800 });
  await panel.getByRole("combobox").selectOption("other");
  assert.ok(await overview.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await click("Bruk denne mappen");
  await click("Avbryt");
  assert.equal(writes.length, 1);
  await click("Bruk denne mappen");
  await click("Fortsett");
  await panel.getByRole("button", { name: "Slå av" }).waitFor();
  assert.deepEqual(writes[1], { action: "change", command: { op: "enable", destination: "other" }, revision: "1a" });
  await click("Slå av");
  await click("Fortsett");
  await panel.getByRole("button", { name: "Bruk denne mappen" }).waitFor();
  assert.equal(policy.enabled, false);
  uncertain = true;
  await click("Ta sikkerhetskopi nå");
  await panel.getByText(/Verten bekreftet ikke/).waitFor();
  assert.equal(await panel.getByRole("combobox").count(), 0);
  await click("Oppdater status");
  await panel.getByRole("combobox").waitFor();
  assert.equal(writes.length, 4);
  for (const target of targets) assert.deepEqual(target, { expected_library_id: id, base_url: host, target_generation: 12 });
  connected = false;
  await click("Oppdater");
  await overview.getByText("Fra siste vertsøyeblikksbilde").last().waitFor();
  await overview.getByText(/Siste automatiske kopi/).waitFor();
  assert.equal(await panel.count(), 0);
  assert.equal(await overview.getByRole("button", { name: "Administrer sikkerhetskopier" }).count(), 0);
  supported = false;
  connected = true;
  await click("Oppdater");
  await overview.getByText(/Oppdater verten for å administrere/).waitFor();
  assert.equal(await overview.getByRole("button", { name: "Administrer sikkerhetskopier" }).count(), 0);
  uncertain = false;
  client = false;
  configure();
  policy.enabled = true;
  copy.at -= 48 * 3600;
  await page.setViewportSize({ width: 1180, height: 860 });
  await page.goto(origin + "/?bfm_locale=en");
  await page.getByText("No automatic backup in the last 48 hours.").waitFor();
  await page.getByRole("button", { name: "Library status", exact: true }).click();
  await click("Manage backups");
  await panel.getByText("Client access to backups").click();
  await click("Revoke");
  await panel.getByText("Change backup access for " + code + "?").waitFor();
  await click("Revoke");
  await panel.getByText("Client access to backups").click();
  await panel.getByRole("button", { name: "Allow access" }).waitFor();
  assert.equal(allowed, false);
  assert.deepEqual(targets.at(-1), { expected_library_id: id, base_url: null, target_generation: 14 });
  assert.deepEqual(errors, []);
});
