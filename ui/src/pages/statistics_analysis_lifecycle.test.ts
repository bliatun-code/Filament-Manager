import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright";
import type { PrinterOverviewRow, StatisticsPeriod, StatisticsPeriodReport } from "../lib/tauri_client";

const customPeriod: StatisticsPeriod = {
  start_at_utc: "2026-09-01T00:00:00Z",
  end_at_utc: "2026-10-01T00:00:00Z",
};
const inventoryOverview = {
  owned_on_hand_grams: 1700,
  total_spools: 2, total_owned_spools: 1, total_borrowed_in_spools: 1,
  in_use: 2, owned_in_use: 1, borrowed_in_in_use: 1,
  low_stock: 0, owned_low_stock: 0, borrowed_in_low_stock: 0,
  total_consumption_30d: 2500, owned_consumption_30d: 1000, borrowed_in_consumption_30d: 1500,
};
const revisions = { inventory: 1, catalog: 2, loans: 3, printers: 4, jobs: 5, wishlist: 6 };
const printers: PrinterOverviewRow[] = [
  {
    printer: { id: "atlas", name: "Atlas", model: "Bambu Lab P1S", created_at: "", updated_at: "" },
    usage: { total_jobs: 3, successful_jobs: 3, failed_jobs: 0, total_used_g: 500 },
    slots: [{ slot_id: "atlas-a1", ams_id: "atlas-ams", slot_index: 0, spool_id: "owned-red", spool_status: "IN_USE", spool_ownership_type: "OWNED", spool_material: "PLA", spool_filament_name: "Basic", spool_color_name: "Red", spool_hex_color: "#FF0000" }],
  },
  {
    printer: { id: "nova", name: "Nova", model: "Prusa MK4S", created_at: "", updated_at: "" },
    usage: { total_jobs: 4, successful_jobs: 3, failed_jobs: 1, total_used_g: 750 },
    slots: [{ slot_id: "nova-ext", ams_id: "nova-ext", slot_index: 0, spool_id: "borrowed-blue", spool_status: "IN_USE", spool_ownership_type: "BORROWED_IN", spool_owner_name: "Test owner", spool_material: "PETG", spool_filament_name: "HF", spool_color_name: "Blue", spool_hex_color: "#0000FF" }],
  },
];

/** Canned backend responses differ by requested range; no page state or handlers are replaced. */
function periodResponse(period: StatisticsPeriod): StatisticsPeriodReport {
  const custom = period.start_at_utc === customPeriod.start_at_utc && period.end_at_utc === customPeriod.end_at_utc;
  const multiplier = custom ? 1 : 2;
  const emptyCoverage = { total_rows: 0, valued_rows: 0, unvalued_rows: 0, covered_grams: 0, uncovered_grams: 0, missing_reasons: [], trace_total_rows: 0, trace_returned_rows: 0, trace_truncated: false };
  return {
    period, total_used_g: 1250 * multiplier, owned_used_g: 500 * multiplier,
    borrowed_in_used_g: 750 * multiplier, total_jobs: 7, successful_jobs: 6, failed_jobs: 1,
    printer_usage: printers.map((row) => ({ printer_id: row.printer.id, ...row.usage, total_used_g: row.usage.total_used_g * multiplier })),
    filament_consumption: [
      { printer_id: "atlas", printer_name: "Atlas", material: "PLA", filament_name: "Basic", color_name: "Red", hex_color: "#FF0000", vendor: "Bambu Lab", ownership_type: "OWNED", used_grams: 500 * multiplier, jobs: 3 },
      { printer_id: "nova", printer_name: "Nova", material: "PETG", filament_name: "HF", color_name: "Blue", hex_color: "#0000FF", vendor: "Prusa", ownership_type: "BORROWED_IN", owner_name: "Test owner", used_grams: 750 * multiplier, jobs: 4 },
    ],
    value_cost: {
      inventory_value: {
        totals: [{ currency: "NOK", ownership_type: "OWNED", amount: 125 }],
        coverage: { ...emptyCoverage, total_rows: 2, valued_rows: 1, unvalued_rows: 1, covered_grams: 500, uncovered_grams: 750, missing_reasons: [{ reason: "purchase_price_missing", rows: 1, grams: 750 }], trace_total_rows: 2, trace_returned_rows: 2 },
      },
      material_cost: { totals: [], coverage: emptyCoverage },
      inventory_trace: [
        { spool_id: "owned-red", material: "PLA", filament_name: "Basic", color_name: "Red", vendor: "Bambu Lab", status: "IN_USE", ownership_type: "OWNED", remaining_g: 500, initial_weight_g: 1000, purchase_price: 250, purchase_currency: "NOK", amount: 125, missing_reasons: [] },
        { spool_id: "borrowed-blue", material: "PETG", filament_name: "HF", color_name: "Blue", vendor: "Prusa", status: "IN_USE", ownership_type: "BORROWED_IN", remaining_g: 750, initial_weight_g: 1000, purchase_price: null, purchase_currency: "NOK", amount: null, missing_reasons: ["purchase_price_missing"] },
      ],
      material_cost_trace: [],
    },
  };
}

async function buildPageHarness() {
  const requireFromUi = createRequire(new URL("../../package.json", import.meta.url));
  const [{ build }, { default: react }, { default: tailwindcss }] = await Promise.all([
    import(pathToFileURL(requireFromUi.resolve("vite")).href),
    import(pathToFileURL(requireFromUi.resolve("@vitejs/plugin-react")).href),
    import(pathToFileURL(requireFromUi.resolve("@tailwindcss/vite")).href),
  ]);
  const entry = fileURLToPath(new URL("./__statistics_analysis_lifecycle__.jsx", import.meta.url));
  const file = (relative: string) => JSON.stringify(fileURLToPath(new URL(relative, import.meta.url)));
  const source = `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import ${file("../index.css")};
    import StatisticsPage from ${file("./statistics.tsx")};
    import { I18nContext } from ${file("../lib/i18n.ts")};
    import { formatMessage } from ${file("../../../src-tauri/companion_browser/message_format.js")};
    let projectRevision = 0, run_usage = {};
    window.__TAURI__={invoke:(command,payload)=> {
      if (command === "project_library_exchange") {
        const revisions = {};
        for (const entry of payload.request.entries || []) revisions[entry.id] = ++projectRevision;
        return Promise.resolve({ rows: [], more: false, revisions, run_usage });
      }
      return window.statisticsInvoke(command,payload);
    }};
    import { saveModelTags } from ${file("../lib/project_tags.ts")};
    import { saveModel } from ${file("../lib/project_library.ts")};
    import { repository } from ${file("../lib/project_repository.ts")};
    import { planKey, saveChanges } from ${file("../lib/inventory_plate_plan.ts")};
    import { startRound } from ${file("../lib/project_rounds.ts")};
    window.seedProduction = async () => {
      const scope='filament-manager:palettes:["test-library"]';
      const digest="c".repeat(64);
      const key=planKey(scope,digest);
      const project={digest,filename:"Shoes.3mf",plates:[{index:3,materials:[]}]};
      await saveModel(scope,project,true);
      saveModelTags(key,["🎄 Christmas","Gifts"]);
      const at=Date.parse("2026-09-13T13:00:00Z");
      const attempt=(id,defect)=>({stage:"completed",at,defect,run:{id,printer:"Atlas",grams:4.96,estimated:true,
        cost:{NOK:1.24},seconds:1220,finished:new Date(at).toISOString(),filaments:[defect?"PLA Red":"PLA Black"]}});
      const summer=attempt("summer");
      summer.run.finished="2026-07-12T10:00:00Z";
      summer.at=Date.parse(summer.run.finished);
      saveChanges(key,3,[summer,attempt("red","color")]);
      startRound(key,0);
      const black=attempt("black");
      black.run.printerId="atlas";
      black.run.cost=null;
      saveChanges(key+":round:1",3,[black]);
      window.priceProduction=async()=>{
        run_usage={black:["atlas",{...black.run,plate:3,success:true,cost:{NOK:2.20}}]};
        await (await repository(scope)).refresh();
      };
    };
    const targets=[];
    window.statisticsLifecycle={targets:()=>targets};
    const i18n={locale:"en",setLocale:()=>{},t:(_key,fallback="",params={})=>formatMessage(fallback,params,"en")};
    createRoot(document.getElementById("root")).render(<I18nContext.Provider value={i18n}>
      <StatisticsPage onOpenAlbum={link=>window.albumLink=link} onOpenFilamentDefaults={target=>targets.push(target)}/>
    </I18nContext.Provider>);
  `;
  const result = await build({
    root: fileURLToPath(new URL("../../", import.meta.url)), configFile: false,
    define: { "process.env.NODE_ENV": JSON.stringify("production") }, logLevel: "error",
    plugins: [{ name: "statistics-analysis-lifecycle", enforce: "pre", resolveId: (id: string) => id === entry ? entry : null, load: (id: string) => id === entry ? source : null }, tailwindcss(), react()],
    build: { write: false, minify: false, cssCodeSplit: false, lib: { entry, formats: ["iife"], name: "StatisticsAnalysisLifecycle" } },
  });
  const output = (Array.isArray(result) ? result : [result]).flatMap((result) => result.output);
  const script = output.find((file) => file.type === "chunk" && file.isEntry)?.code;
  assert.ok(script);
  const css = output
    .filter((file) => file.type === "asset" && file.fileName.endsWith(".css"))
    .map((file) => file.source).join("\n");
  assert.ok(css);
  return `<html lang="en"><head><meta charset="UTF-8"><style>${css}</style></head><body><div id="root"></div><script>${script.replaceAll("</script", "<\\/script")}</script></body></html>`;
}

async function selectedView(page: Page, view: "consumption" | "value" | "production" | "year" | "printers") {
  await page.waitForFunction((expected) => {
    const tab = document.getElementById(`statistics-view-${expected}`);
    const panel = document.getElementById(`statistics-panel-${expected}`);
    return tab?.getAttribute("aria-selected") === "true" && panel?.hidden === false;
  }, view);
}

async function focusedTab(page: Page, view: "consumption" | "value" | "production" | "year" | "printers") {
  await selectedView(page, view);
  assert.equal(await page.evaluate(() => document.activeElement?.id), `statistics-view-${view}`);
}

async function closeDialog(page: Page) {
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
}

test("actual StatisticsPage keeps its range, keyboard navigation, filters and detail actions across analysis views", { timeout: 60_000 }, async () => {
  const html = await buildPageHarness();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ locale: "en-US", timezoneId: "UTC", viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    const consoleIssues: string[] = [];
    const requests: string[] = [];
    const slowStarted = Promise.withResolvers<void>();
    const releaseSlow = Promise.withResolvers<void>();
    const lateStatusChecked = Promise.withResolvers<void>();
    let lateReturning = false;
    let raceReport = 0;
    let holdTrace = false;
    const traceStarted = Promise.withResolvers<void>();
    const releaseTrace = Promise.withResolvers<void>();
    const calls: { command: string; payload: Record<string, unknown> }[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "warning" || message.type() === "error") consoleIssues.push(message.text());
    });
    await page.route("**/*", (route) => {
      if (route.request().isNavigationRequest() && route.request().url() === "http://statistics.test/") {
        return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
      }
      requests.push(route.request().url());
      return route.abort();
    });
    await page.exposeFunction("statisticsInvoke", async (command: string, payload: Record<string, unknown> = {}) => {
      calls.push({ command, payload });
      switch (command) {
        case "export_label_png": return "/Downloads/print-year.png";
        case "open_exported_label_file": return;
        case "get_library_sync_page_status":
          if (lateReturning) lateStatusChecked.resolve();
          return {
            mode: "STANDALONE", host_base_url: null, host_device_name: null,
            library_id: "test-library", target_generation: 1, client_auth_paired: false,
          };
        case "get_library_domain_revisions": return revisions;
        case "get_purchase_queue_page": return { rows: [], offset: 0, matched: 0 };
        case "ensure_dashboard_purchase": {
          assert.deepEqual(payload.target, { mode:"STANDALONE", library_id:"test-library", host_base_url:null, target_generation:1 });
          const input = payload.input as { quantity:number; color_name:string };
          assert.equal(input.quantity, 1);
          assert.equal(input.color_name, "Red");
          if (calls.filter(call => call.command === command).length === 1) throw new Error("Connection closed");
          return { status:"WISHLIST", itemId:"new-red", kind:"CREATED" };
        }
        case "get_stock_card_page":
          assert.deepEqual(payload.target, {base_url:null, expected_library_id:"test-library", target_generation:1});
          return { visible:1, revisions:[revisions.inventory, revisions.catalog], cards:[{ rows:[{
            master: { material:"PLA", filament_name:"Basic", color_name:"Red", hex_color:"#FF0000", vendor:"Bambu Lab" },
            spool: { id:"owned-red", status:"IN_STOCK", ownership_type:"OWNED", remaining_g:250 },
          }] }] };
        case "inventory_overview": return inventoryOverview;
        case "list_printer_overview": return printers;
        case "list_loan_usage_by_person": return [];
        case "statistics_period_report": {
          const report = periodResponse(payload.period as StatisticsPeriod);
          if (report.period.start_at_utc.endsWith("-01-01T00:00:00Z") &&
              report.period.end_at_utc.endsWith("-01-01T00:00:00Z")) {
            const at = Date.parse(report.period.start_at_utc) / 1000;
            report.print_activity = { empty_spools: 2, timed: 1, seconds: 94000, longest_at: at, longest_seconds: 94000, jobs: [[at, 1]] };
          }
          if (payload.trace === "summary") {
            report.value_cost!.trace = "summary";
            report.value_cost!.inventory_trace = [];
            report.value_cost!.inventory_value.coverage.trace_returned_rows = 0;
          } else {
            assert.equal(payload.trace, "inventory");
            report.value_cost!.trace = "inventory";
            if (holdTrace) {
              traceStarted.resolve();
              await releaseTrace.promise;
              report.value_cost!.inventory_trace[0].filament_name = "Obsolete detail";
            }
          }
          if (raceReport === 1) {
            raceReport++;
            slowStarted.resolve();
            await releaseSlow.promise;
            lateReturning = true;
            return { ...report, total_used_g: 7120 };
          }
          return raceReport ? { ...report, total_used_g: 8230 } : report;
        }
        default: throw new Error(`Unexpected command in isolated statistics test: ${command}`);
      }
    });
    await page.goto("http://statistics.test/", { waitUntil: "domcontentloaded" });
    await page.getByText("2.50 kg", { exact: true }).waitFor();
    const periodCalls = () => calls.filter((call) => call.command === "statistics_period_report");
    const tabs = page.getByRole("tablist", { name: "Statistics views", exact: true });
    assert.equal(await tabs.getByRole("tab").count(), 5);
    await page.getByRole("button", { name: "Custom range", exact: true }).click();
    await page.getByLabel("Start date", { exact: true }).fill("2026-09-01");
    await page.getByLabel("End date", { exact: true }).fill("2026-09-30");
    const initialCallCount = periodCalls().length;
    await tabs.getByRole("tab", { name: "Inventory value", exact: true }).click();
    await tabs.getByRole("tab", { name: "Inventory value", exact: true }).press("ArrowRight");
    await focusedTab(page, "production");
    await tabs.getByRole("tab", { name: "Production", exact: true }).press("ArrowRight");
    await focusedTab(page, "year");
    const yearPanel = page.getByTestId("print-year");
    assert.match(await yearPanel.getByTestId("year-recap").innerText(), /Blue/);
    const poster = yearPanel.getByRole("button", { name: "Year poster" });
    await poster.click();
    const preview = page.getByTestId("poster-preview");
    await preview.evaluate((image: HTMLImageElement) => image.decode());
    assert.deepEqual(await preview.evaluate((image: HTMLImageElement) => [image.naturalWidth, image.naturalHeight]), [2480, 3508]);
    const posterDialog = page.getByRole("dialog");
    assert.equal(await posterDialog.getByRole("checkbox").count(), 0);
    await posterDialog.getByRole("button", { name: "Save PNG to Downloads" }).click();
    await posterDialog.getByRole("button", { name: "Open saved file" }).click();
    const png = calls.find(c => c.command === "export_label_png")?.payload;
    assert.equal(png?.filenameStem, "filament-manager-" + new Date().getFullYear());
    assert.ok(png?.pngBase64 === await preview.getAttribute("src"));
    assert.equal(calls.find(c => c.command === "open_exported_label_file")?.payload.path, "/Downloads/print-year.png");
    await posterDialog.getByRole("button", { name: "Light", exact: true }).click();
    await preview.evaluate((image: HTMLImageElement) => image.decode());
    assert.ok(png?.pngBase64 !== await preview.getAttribute("src"));
    const headline = posterDialog.getByRole("textbox", { name: "Headline" });
    await headline.fill("Winter workshop");
    await posterDialog.getByRole("button", { name: /^Palette 3/ }).click();
    await preview.evaluate((image: HTMLImageElement) => image.decode());
    assert.match(await preview.getAttribute("alt") ?? "", /Winter workshop/);
    await posterDialog.getByRole("button", { name: "Restore", exact: true }).click();
    await preview.evaluate((image: HTMLImageElement) => image.decode());
    assert.equal(await headline.inputValue(), "");
    assert.ok(png?.pngBase64 === await preview.getAttribute("src"));
    await page.keyboard.press("Escape");
    await posterDialog.waitFor({ state: "detached" });
    assert.ok(await poster.evaluate(el => el === document.activeElement));
    await yearPanel.getByRole("button", { name: "Jan · Jobs · 1" }).click();
    await yearPanel.getByText("Jan 1 · Jobs · 1").waitFor();
    assert.equal(await page.getByRole("group", { name: "Reporting period" }).count(), 0);
    const year = new Date().getFullYear();
    await page.getByRole("combobox", { name: "My print year" }).selectOption(String(year - 1));
    await yearPanel.getByText((year - 1) + " · My print year").waitFor();
    assert.equal(await yearPanel.getByText("Jan 1 · Jobs · 1").count(), 0);
    await tabs.getByRole("tab", { name: "My print year", exact: true }).press("ArrowRight");
    await focusedTab(page, "printers");
    await tabs.getByRole("tab", { name: "Printers", exact: true }).press("Home");
    await focusedTab(page, "consumption");
    await tabs.getByRole("tab", { name: "Consumption", exact: true }).press("End");
    await focusedTab(page, "printers");
    await tabs.getByRole("tab", { name: "Printers", exact: true }).press("ArrowRight");
    await focusedTab(page, "consumption");
    await tabs.getByRole("tab", { name: "Consumption", exact: true }).press("ArrowLeft");
    await focusedTab(page, "printers");
    await tabs.getByRole("tab", { name: "Consumption", exact: true }).click();
    assert.equal(await page.getByLabel("Start date", { exact: true }).inputValue(), "2026-09-01");
    assert.equal(await page.getByLabel("End date", { exact: true }).inputValue(), "2026-09-30");
    assert.equal(await page.getByRole("button", { name: "Custom range", exact: true }).getAttribute("aria-pressed"), "false");
    assert.equal(periodCalls().length, initialCallCount + 2, "only the two calendar years are requested");
    assert.deepEqual(periodCalls().at(-1)?.payload.period, {
      start_at_utc: (year - 1) + "-01-01T00:00:00Z", end_at_utc: year + "-01-01T00:00:00Z",
    });
    await page.getByRole("button", { name: "Apply range", exact: true }).click();
    await page.getByText("1.25 kg", { exact: true }).waitFor();
    assert.deepEqual(periodCalls().at(-1)?.payload.period, customPeriod);
    const appliedCallCount = periodCalls().length;
    const appliedRange = await page.getByRole("group", { name: "Reporting period", exact: true }).locator("..").locator('[aria-live="polite"]').textContent();
    assert.match(appliedRange ?? "", /Sep/);

    await page.evaluate("window.seedProduction()");
    await tabs.getByRole("tab", { name: "Production", exact: true }).click();
    const production = page.getByTestId("production-analysis");
    await production.getByText("PLA Red", { exact: true }).waitFor();
    assert.doesNotMatch(await production.innerText(), /PLA Black/);
    assert.match(await production.innerText(), /50%/);
    assert.match(await production.innerText(), /9\.92/);
    assert.match(await production.innerText(), /1\.24.*\(1\/2\)/);
    await page.evaluate("window.priceProduction()");
    await production.getByText(/3\.44/).first().waitFor();
    assert.match(await production.innerText(), /9\.92/);
    const wheel = production.getByTestId("project-wheel");
    assert.match(await wheel.locator("li").innerText(), /Shoes\s*2/);
    assert.equal(await wheel.getByRole("button", { name: /^July 2026/ }).isDisabled(), true);
    const tags = production.getByTestId("tag-analysis");
    const christmas = tags.getByRole("button", { name: /Christmas/ });
    assert.match(await christmas.innerText(), /Complete sets\s*·\s*1/);
    await christmas.click();
    assert.equal(await christmas.getAttribute("aria-pressed"), "true");
    await tags.getByRole("button", { name: /^All/ }).click();
    assert.equal(await christmas.getAttribute("aria-pressed"), "false");
    assert.equal(periodCalls().length, appliedCallCount);
    await tabs.getByRole("tab", { name: "Consumption", exact: true }).click();
    const openConsumption = page.getByRole("button", { name: "Consumption by filament", exact: true });
    await openConsumption.click();
    const dialog = page.getByRole("dialog");
    const count = dialog.locator('[aria-live="polite"][aria-atomic="true"]');
    assert.equal(await count.textContent(), "2 / 2 results");
    await dialog.getByRole("combobox", { name: /^Vendor/ }).selectOption("Bambu Lab");
    await count.getByText("1 / 2 results", { exact: true }).waitFor();
    await dialog.getByRole("combobox", { name: /^Material/ }).selectOption("PLA");
    await dialog.getByRole("combobox", { name: /^Ownership/ }).selectOption("OWNED");
    await dialog.getByRole("combobox", { name: /^Most used/ }).selectOption("NAME_ASC");
    await dialog.getByLabel("Search filament, color, vendor or owner", { exact: true }).fill("no-such-filament");
    await dialog.getByText("No rows match current filters.", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Reset filters", exact: true }).click();
    await count.getByText("2 / 2 results", { exact: true }).waitFor();
    assert.equal(await dialog.getByRole("combobox", { name: /^Vendor/ }).inputValue(), "ALL");
    assert.equal(await dialog.getByRole("combobox", { name: /^Ownership/ }).inputValue(), "ALL");
    await dialog.getByRole("combobox", { name: /^Vendor/ }).selectOption("Bambu Lab");
    await count.getByText("1 / 2 results", { exact: true }).waitFor();
    await dialog.getByRole("combobox", { name: /^Vendor/ }).press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await openConsumption.evaluate((element) => element === document.activeElement), true);

    await tabs.getByRole("tab", { name: "Inventory value", exact: true }).click();
    const valuePanel = page.getByRole("tabpanel", { name: "Inventory value", exact: true });
    const calculation = valuePanel.locator("summary", { hasText: "Calculation and data coverage" }).first();
    await calculation.click();
    await valuePanel.getByRole("button", { name: "Purchase price is missing. Open filament defaults", exact: true }).click();
    assert.deepEqual(await page.evaluate("statisticsLifecycle.targets()"), ["GROUP_PRICING"]);
    const trace = valuePanel.getByRole("button", { name: "Trace inventory value", exact: true });
    assert.equal(periodCalls().filter(call => call.payload.trace === "inventory").length, 0);
    await trace.click();
    await valuePanel.getByText("Showing 2 of 2 available trace rows (2 total).", { exact: true }).waitFor();
    await tabs.getByRole("tab", { name: "Printers", exact: true }).click();
    await page.getByRole("tabpanel", { name: "Printers", exact: true }).getByRole("button", { name: /Atlas/ }).click();
    await page.getByRole("dialog", { name: /Consumption by filament · Atlas/ }).waitFor();
    assert.equal(await dialog.getByRole("combobox", { name: /^Vendor/ }).inputValue(), "Bambu Lab");
    await closeDialog(page);
    await tabs.getByRole("tab", { name: "Inventory value", exact: true }).click();
    assert.equal(await trace.getAttribute("aria-expanded"), "true");
    assert.equal(await calculation.locator("..").getAttribute("open"), "");
    await valuePanel.getByText("Showing 2 of 2 available trace rows (2 total).", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("Start date", { exact: true }).inputValue(), "2026-09-01");
    assert.equal(await page.getByLabel("End date", { exact: true }).inputValue(), "2026-09-30");
    assert.equal(await page.getByRole("button", { name: "Custom range", exact: true }).getAttribute("aria-pressed"), "true");
    assert.equal(await page.getByRole("group", { name: "Reporting period", exact: true }).locator("..").locator('[aria-live="polite"]').textContent(), appliedRange);
    assert.equal(periodCalls().filter(call => call.payload.trace === "summary").length, appliedCallCount);
    assert.equal(periodCalls().filter(call => call.payload.trace === "inventory").length, 1);

    await tabs.getByRole("tab", { name: "Consumption", exact: true }).click();
    await openConsumption.click();
    assert.equal(await dialog.getByRole("combobox", { name: /^Vendor/ }).inputValue(), "Bambu Lab");
    await closeDialog(page);
    for (const [button, heading] of [
      [/^Logged Jobs/, "Logged jobs by printer"],
      [/^Failed Jobs/, "Failed jobs by printer"],
      [/^Active loaded slots/, "Active loaded slots"],
    ] as const) {
      await page.getByRole("button", { name: button }).click();
      await page.getByRole("dialog", { name: heading, exact: true }).waitFor();
      await closeDialog(page);
    }
    const compare = page.getByRole("button", { name: "Compare with previous period" });
    await compare.click();
    const chart = page.locator(".statistics-comparison");
    await chart.waitFor();
    assert.deepEqual(periodCalls().at(-1)?.payload.period, {
      start_at_utc: "2026-08-02T00:00:00Z", end_at_utc: customPeriod.start_at_utc,
    });
    assert.match(await chart.innerText(), /−50%/);
    const reads = periodCalls().length;
    const breakdown = page.locator(".usage-breakdown");
    await breakdown.getByRole("button", { name: "Color name" }).press("Enter");
    const firstGroup = breakdown.locator("summary").first();
    assert.match(await firstGroup.innerText(), /Blue.*−750 g/s);
    await firstGroup.click();
    assert.match(await breakdown.locator("details[open]").innerText(), /1,500 g/);
    await breakdown.getByRole("button", { name: "Vendor" }).click();
    assert.match(await firstGroup.innerText(), /Prusa/);
    assert.equal(await breakdown.locator("details[open]").count(), 0);
    await breakdown.getByRole("button", { name: "Material" }).click();
    assert.match(await firstGroup.innerText(), /PETG/);
    await chart.getByRole("button", { name: "Logged Jobs" }).press("Enter");
    assert.match(await chart.innerText(), /0%/);
    assert.equal(periodCalls().length, reads);
    await page.setViewportSize({ width: 390, height: 800 });
    assert.ok(await chart.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(calls.some(call => call.command === "get_stock_card_page"), false);
    const plannerToggle = page.locator("summary").filter({ hasText: "Restock planner" });
    await plannerToggle.click();
    const planner = page.locator(".restock-plan");
    await planner.waitFor();
    assert.equal(await planner.locator("li").count(), 1);
    assert.match(await planner.innerText(), /Bambu Lab/);
    assert.doesNotMatch(await planner.innerText(), /Prusa/);
    assert.match(await planner.innerText(), /\+750 g/);
    assert.ok(await planner.evaluate(el => el.scrollWidth <= el.clientWidth));
    await planner.getByRole("button", { name: /Estimated shortage/ }).click();
    assert.equal(await planner.locator("button[aria-pressed=true]").count(), 1);
    const addWish = planner.getByRole("button", { name: /Add to wishlist/ });
    await addWish.click();
    await planner.getByText(/Save unconfirmed/).waitFor();
    assert.equal(await addWish.count(), 0);
    await planner.getByRole("button", {name:"Refresh"}).click();
    await addWish.waitFor();
    assert.equal(calls.filter(call => call.command === "ensure_dashboard_purchase").length, 1);
    await addWish.click();
    await planner.getByText(/Wishlist × 1/).waitFor();
    assert.equal(await addWish.count(), 0);
    await plannerToggle.click();
    await planner.waitFor({ state: "detached" });
    await page.setViewportSize({ width: 1280, height: 900 });
    await tabs.getByRole("tab", { name: "Inventory value", exact: true }).click();
    await trace.click(); // Close the already loaded trace.
    holdTrace = true;
    await trace.click();
    await traceStarted.promise;
    await tabs.getByRole("tab", { name: "Consumption", exact: true }).click();
    raceReport = 1;
    assert.equal(calls.filter(call => call.command === "list_spools").length, 0, "opening Statistics needs no local spool list");
    const raceStart = calls.length;
    await page.getByRole("button", { name: "Last 90 days", exact: true }).click();
    await slowStarted.promise;
    assert.equal(await chart.count(), 0);
    await page.getByRole("button", { name: "Last 12 months", exact: true }).click();
    await page.getByText("8.23 kg", { exact: true }).first().waitFor();
    releaseTrace.resolve();
    releaseSlow.resolve();
    // Wait for the late request's final target check and the following React render.
    await lateStatusChecked.promise;
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await tabs.getByRole("tab", { name: "Inventory value", exact: true }).click();
    assert.equal(await trace.getAttribute("aria-expanded"), "false");
    assert.equal(await page.getByText(/Obsolete detail/).count(), 0);
    await tabs.getByRole("tab", { name: "Consumption", exact: true }).click();
    assert.equal(await page.getByText("7.12 kg", { exact: true }).count(), 0);
    assert.equal(await page.getByText("8.23 kg", { exact: true }).first().isVisible(), true);
    assert.equal(calls.slice(raceStart).filter(call => call.command === "list_spools").length, 0);
    await tabs.getByRole("tab", { name: "Production", exact: true }).click();
    await wheel.getByRole("combobox").selectOption("2026");
    await wheel.getByRole("button", { name: /^July 2026/ }).press("Enter");
    assert.equal(await wheel.locator("h4").textContent(), "July 2026");
    assert.match(await wheel.locator("li").innerText(), /Shoes\s*1/);
    assert.equal(await page.getByLabel("Start date", { exact: true }).inputValue(), "2026-01-01");
    assert.equal(await page.getByLabel("End date", { exact: true }).inputValue(), "2026-12-31");
    await tabs.getByRole("tab", { name: "My print year", exact: true }).click();
    await page.getByRole("combobox", { name: "My print year" }).selectOption("2026");
    const mosaic = yearPanel.getByTestId("year-mosaic");
    await mosaic.getByRole("button", { name: /Shoes/ }).click();
    assert.deepEqual(await page.evaluate("window.albumLink"), {
      scope: 'filament-manager:palettes:["test-library"]', generation: 1, year: 2026,
      card: "c".repeat(64) + ":" + Date.UTC(2026, 8, 1),
    });
    await poster.click();
    const chosen = posterDialog.getByRole("button", { name: "Selected projects", exact: true });
    await chosen.click();
    const savePoster = posterDialog.getByRole("button", { name: "Save PNG to Downloads" });
    assert.ok(await savePoster.isDisabled());
    await posterDialog.getByRole("button", { name: "Shoes", exact: true }).click();
    await headline.fill("Gift collection");
    await preview.evaluate((image: HTMLImageElement) => image.decode());
    const selectionImage = await preview.getAttribute("src");
    const templates = posterDialog.getByTestId("poster-templates");
    await templates.locator("summary").click();
    await templates.getByRole("textbox").fill("Winter");
    await templates.getByRole("button", { name: "Save", exact: true }).click();
    await posterDialog.getByRole("button", { name: "Close", exact: true }).click();
    await poster.click();
    await templates.locator("summary").click();
    await templates.getByRole("button", { name: /^Winter/ }).click();
    assert.equal(await chosen.getAttribute("aria-pressed"), "true");
    assert.equal(await headline.inputValue(), "Gift collection");
    await preview.evaluate((image: HTMLImageElement) => image.decode());
    assert.ok(selectionImage === await preview.getAttribute("src"));
    await templates.getByRole("button", { name: "Remove · Winter" }).click();
    await templates.getByRole("button", { name: "Remove?" }).click();
    assert.equal(await templates.locator("li").count(), 0);
    await posterDialog.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("combobox", { name: "My print year" }).selectOption("2025");
    await yearPanel.getByText("2025 · My print year").waitFor();
    assert.equal(await mosaic.count(), 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(consoleIssues, []);
    assert.deepEqual(requests, [], "the fixture must never reach a Host, printer or external service");
  } finally {
    await context.close();
    await browser.close();
  }
});

test("Statistics keeps its layout and last report visible while changing periods", { timeout: 60_000 }, async (t) => {
  const html = await buildPageHarness();
  const browser = await chromium.launch({ headless: true });
  try {
    for (const scenario of [
      { mode: "HOST", tab: "Consumption", total: "2.50 kg" },
      { mode: "CLIENT", tab: "Inventory value", total: /NOK\s125\.00/ },
    ] as const) {
      await t.test(scenario.mode, async () => {
        const page = await browser.newPage({ locale: "en-US", timezoneId: "UTC", viewport: { width: 1280, height: 900 } });
        const reportStarted = Promise.withResolvers<void>();
        const releaseReport = Promise.withResolvers<void>();
        const failedReportStarted = Promise.withResolvers<void>();
        const releaseFailure = Promise.withResolvers<void>();
        let reportCalls = 0;
        const cacheReads: string[] = [];
        try {
          page.setDefaultTimeout(8_000);
          await page.route("**/*", (route) => {
            if (route.request().isNavigationRequest() && route.request().url() === "http://statistics.test/") {
              return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
            }
            return route.abort();
          });
          await page.exposeFunction("statisticsInvoke", async (command: string, payload: Record<string, unknown> = {}) => {
            switch (command) {
              case "get_library_sync_page_status":
                return {
                  mode: scenario.mode, host_base_url: "https://host.test", library_id: "test-library",
                  host_device_name: "Test Host", target_generation: 1, client_auth_paired: scenario.mode === "CLIENT",
                };
              case "get_library_domain_revisions":
              case "fetch_library_sync_domain_revisions": return revisions;
              case "list_spools":
              case "fetch_library_sync_spool_snapshot":
                cacheReads.push(command);
                throw new Error("Current libraries supply forecast stock in the overview");
              case "fetch_cached_library_sync_spools":
              case "fetch_cached_library_sync_printer_overview":
              case "fetch_cached_library_sync_loans":
                cacheReads.push(command);
                return null;
              case "inventory_overview":
                return inventoryOverview;
              case "fetch_library_sync_snapshot":
                return { inventory: inventoryOverview, captured_at: "2026-09-15T00:00:00Z" };
              case "list_printer_overview":
              case "fetch_library_sync_printer_overview":
                return printers;
              case "list_loan_usage_by_person": return [];
              case "fetch_library_sync_loans": return { captured_at: "now", rows: [] };
              case "statistics_period_report":
              case "fetch_library_sync_statistics_period_report": {
                const period = command === "statistics_period_report"
                  ? payload.period as StatisticsPeriod
                  : (payload.input as { period: StatisticsPeriod }).period;
                const report = periodResponse(period);
                reportCalls += 1;
                if (reportCalls === 1) return report;
                if (reportCalls === 3) {
                  failedReportStarted.resolve();
                  await releaseFailure.promise;
                  throw new Error("Statistics report request failed");
                }
                reportStarted.resolve();
                await releaseReport.promise;
                return { ...report, total_used_g: 2230 };
              }
              default:
                throw new Error(`Unexpected command in isolated statistics test: ${command}`);
            }
          });
          await page.goto("http://statistics.test/", { waitUntil: "domcontentloaded" });
          const tabs = page.getByRole("tablist", { name: "Statistics views" });
          await tabs.getByRole("tab", { name: scenario.tab }).click();
          const panel = page.getByRole("tabpanel", { name: scenario.tab });
          const total = panel.getByText(scenario.total, { exact: true });
          await total.waitFor();
          if (scenario.mode === "CLIENT") {
            await tabs.getByRole("tab", { name: "Inventory value", exact: true }).click();
            const legacyPanel = page.getByRole("tabpanel", { name: "Inventory value", exact: true });
            const traceButton = legacyPanel.getByRole("button", { name: "Trace inventory value", exact: true });
            await traceButton.click();
            await legacyPanel.getByText("Showing 2 of 2 available trace rows (2 total).", { exact: true }).waitFor();
            assert.equal(reportCalls, 1, "a legacy Host already supplied the rows");
            await traceButton.click();
            await tabs.getByRole("tab", { name: scenario.tab }).click();
          }
          await page.evaluate(async () => { await document.fonts.ready; });

          const selectedRange = page.getByText(/^Selected: /);
          const previousRange = (await selectedRange.innerText()).replace(/^Selected: /, "");
          const previousPanelRange = panel.getByText(previousRange, { exact: true }).first();
          assert.equal(await previousPanelRange.isVisible(), true);
          const originalTabBounds = await tabs.boundingBox();
          const originalPanelBounds = await panel.boundingBox();
          assert.ok(originalTabBounds && originalPanelBounds);

          const nextPreset = page.getByRole("button", { name: "Last 90 days", exact: true });
          await nextPreset.click();
          await reportStarted.promise;
          await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          const pendingFeedback = page.getByText(/Update or reconnect the host|Value and cost data is unavailable|Loading value and cost data|^Loading\.\.\.$/).and(page.locator(":visible"));
          assert.equal(await pendingFeedback.count(), 0);
          assert.equal(await nextPreset.getAttribute("aria-pressed"), "true");
          const nextRange = (await selectedRange.innerText()).replace(/^Selected: /, "");
          assert.notEqual(nextRange, previousRange);
          assert.equal(await previousPanelRange.isVisible(), true);
          assert.equal(await total.isVisible(), true);
          assert.deepEqual(await tabs.boundingBox(), originalTabBounds);
          assert.deepEqual(await panel.boundingBox(), originalPanelBounds);

          releaseReport.resolve();
          await panel.getByText(nextRange, { exact: true }).first().waitFor();
          assert.equal(await previousPanelRange.isVisible(), false);
          assert.equal(await pendingFeedback.count(), 0);
          if (scenario.mode === "HOST") {
            await panel.getByText("2.23 kg", { exact: true }).waitFor();
          } else {
            assert.equal(await total.isVisible(), true);
          }

          const failure = page.getByText(scenario.mode === "HOST"
            ? "Failed to load statistics."
            : /The request could not be completed/).and(page.locator(":visible"));
          await page.getByRole("button", { name: "Last 12 months", exact: true }).click();
          await failedReportStarted.promise;
          assert.equal(await failure.count(), 0);
          assert.equal(await pendingFeedback.count(), 0);
          releaseFailure.resolve();
          await failure.first().waitFor();
          assert.deepEqual(cacheReads, [], "a period-only failure needs no cached lists");
        } finally {
          releaseReport.resolve();
          releaseFailure.resolve();
          await page.close();
        }
      });
    }
  } finally {
    await browser.close();
  }
});
