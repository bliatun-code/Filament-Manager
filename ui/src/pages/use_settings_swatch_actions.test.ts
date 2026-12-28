import assert from "node:assert/strict";
import test from "node:test";
import type { CatalogWriteTarget } from "../lib/catalog_writes";
import { createAppError } from "../lib/error_text";
import type { MasterCatalogRow } from "../lib/tauri_client";
import { buildSettingsSwatchDrafts } from "./settings_catalog_model";
import { useSettingsSwatchActions as createSwatchActions } from "./use_settings_swatch_actions";

type Call = { command: string; payload: Record<string, unknown> };
type Fill = { master_id: string; hex_color: string };

const LOCAL: CatalogWriteTarget = { clientReadOnly: false };
const CLIENT: CatalogWriteTarget = {
  clientReadOnly: true,
  clientHostBaseUrl: "http://host-a",
  clientLibraryId: "library-a",
  clientTargetGeneration: 4,
};
const HOST = {
  base_url: "http://host-a",
  expected_library_id: "library-a",
  expected_target_generation: 4,
};
const ORANGE = "#F97316";
const BLUE = "#2563EB";

function missing(id: string, color_name: string): MasterCatalogRow {
  return {
    id,
    material: "PLA",
    filament_name: "PLA+",
    color_name,
    hex_color: null,
    product_url: `https://example.invalid/${id}`,
    default_weight: 1000,
    vendor: "eSUN",
    is_discontinued: false,
  };
}

function chosenPayload(master: MasterCatalogRow, hex_color: string) {
  const { id, material, filament_name, color_name, product_url, vendor, default_weight } = master;
  return { master_id: id, material, filament_name, color_name, hex_color, product_url, vendor, default_weight };
}

// The app keeps the first runtime it finds, so every run shares this one.
let invoke: (command: string, payload: Record<string, unknown>) => Promise<unknown>;
const testWindow = {
  __TAURI__: { invoke: (command: string, payload: Record<string, unknown>) => invoke(command, payload) },
} as unknown as Window & typeof globalThis;

/** Runs one action against a fake runtime and records what the user would see. */
async function run(
  action: "bulk" | "save",
  options: {
    masters: MasterCatalogRow[];
    drafts?: Record<string, string>;
    target?: CatalogWriteTarget;
    confirmed?: boolean;
    answer?: (call: Call, index: number) => unknown;
  },
) {
  const { masters, drafts = {}, target = LOCAL, confirmed = true } = options;
  const calls: Call[] = [];
  const seen = { calls, error: null as string | null, info: null as string | null, reloads: 0, busy: false };
  const answer = options.answer ?? (({ command, payload }: Call) =>
    command.includes("fill_missing")
      ? { filled_count: (payload.fills as Fill[]).length, skipped_count: 0 }
      : "ok");
  const previousWindow = globalThis.window;
  const previousConsoleError = console.error;
  console.error = () => {};
  globalThis.window = testWindow;
  invoke = async (command, payload) => {
    calls.push({ command, payload });
    const value = answer({ command, payload }, calls.length - 1);
    if (value instanceof Error) throw value;
    return value;
  };
  try {
    const actions = createSwatchActions({
      busy: false,
      clearConfirmBulkSwatch: () => {},
      confirmBulkSwatch: confirmed,
      reloadSettings: async () => { seen.reloads += 1; },
      setConfirmBulkSwatch: () => {},
      setError: (value) => { seen.error = value; },
      setInfo: (value) => { seen.info = value; },
      setSwatchBusy: (value) => { seen.busy = value; },
      settingsSwatchBulkMessageLabels: () => ({
        confirmBulkSwatchTapAgain: "confirm", failed: "failed", noMissingSwatches: "none missing",
        noVisibleMissingSwatchesCouldBeAutoFilled: "none filled", skipped: "skipped",
        swatchBulkUpdateCompleted: "done", updated: "updated",
      }),
      settingsSwatchErrorMessageLabels: () => ({
        fillHostUnsupported: "update the Host", invalidSwatchHex: "invalid",
        saveSwatchFailed: "not saved", saveUnconfirmed: "unconfirmed",
      }),
      settingsSwatchSavedMessageLabels: () => ({ swatchSaved: "saved" }),
      swatchBusy: false,
      // The page gives every row a draft with its suggested color.
      swatchDraftById: { ...buildSettingsSwatchDrafts(masters), ...drafts },
      target,
      tauri: true,
      visibleMissingSwatchMasters: masters,
    });
    await (action === "bulk"
      ? actions.handleBulkAutoFillMissingSwatches()
      : actions.handleSaveMissingSwatch(masters[0]));
  } finally {
    globalThis.window = previousWindow;
    console.error = previousConsoleError;
  }
  assert.equal(seen.busy, false);
  return seen;
}

const orange = missing("orange", "Orange");
const blue = missing("blue", "Blue");

test("auto-fill sends only the row and its suggested color", async () => {
  const seen = await run("bulk", { masters: [orange, blue] });
  assert.deepEqual(seen.calls, [{
    command: "fill_missing_catalog_swatches",
    payload: { fills: [
      { master_id: "orange", hex_color: ORANGE },
      { master_id: "blue", hex_color: BLUE },
    ] },
  }]);
  assert.equal(seen.info, "done: updated 2.");
  assert.equal(seen.reloads, 1);
});

test("auto-fill waits for the confirmation", async () => {
  const seen = await run("bulk", { masters: [orange], confirmed: false });
  assert.deepEqual(seen.calls, []);
  assert.equal(seen.info, "confirm");
});

test("a color the user changed is saved as an edit during auto-fill", async () => {
  const seen = await run("bulk", {
    masters: [orange, blue, missing("invalid", "Red")],
    drafts: { blue: "#0a0b0c", invalid: "#12" },
  });
  assert.deepEqual(seen.calls, [
    { command: "fill_missing_catalog_swatches", payload: { fills: [{ master_id: "orange", hex_color: ORANGE }] } },
    { command: "update_master_catalog_entry", payload: { input: chosenPayload(blue, "#0A0B0C") } },
  ]);
  assert.equal(seen.info, "done: updated 2, skipped 1.");
});

test("saving one row counts as an edit, also with the suggested color", async () => {
  for (const [drafts, hexColor] of [[{}, ORANGE], [{ orange: "#abc" }, "#ABC"]] as const) {
    const seen = await run("save", { masters: [orange], drafts });
    assert.deepEqual(seen.calls, [
      { command: "update_master_catalog_entry", payload: { input: chosenPayload(orange, hexColor) } },
    ]);
    assert.match(seen.info ?? "", /^saved: /);
  }
});

test("a Client sends both kinds of color to its exact Host", async () => {
  const seen = await run("bulk", { masters: [orange, blue], drafts: { blue: "#0a0b0c" }, target: CLIENT });
  assert.deepEqual(seen.calls, [
    {
      command: "fill_missing_library_sync_host_catalog_swatches",
      payload: { target: HOST, fills: [{ master_id: "orange", hex_color: ORANGE }] },
    },
    {
      command: "update_library_sync_host_master_catalog_entry",
      payload: { input: { ...HOST, ...chosenPayload(blue, "#0A0B0C") } },
    },
  ]);
});

test("a Client without a complete Host target sends no guesses", async () => {
  const seen = await run("bulk", { masters: [orange], target: { ...CLIENT, clientTargetGeneration: null } });
  assert.deepEqual(seen.calls, []);
  assert.equal(seen.error, "none filled failed 1.");
});

test("an older Host stops auto-fill before anything is saved", async () => {
  const seen = await run("bulk", {
    masters: [orange, blue],
    drafts: { blue: "#0a0b0c" },
    target: CLIENT,
    answer: () => createAppError("catalog.swatches.host_unsupported"),
  });
  assert.equal(seen.calls.length, 1);
  assert.equal(seen.error, "update the Host");
  assert.equal(seen.reloads, 0, "a reload would discard the user's drafts");
});

test("rows that got a color in the meantime are reported as skipped", async () => {
  const seen = await run("bulk", {
    masters: [orange, blue],
    answer: () => ({ filled_count: 1, skipped_count: 1 }),
  });
  assert.equal(seen.info, "done: updated 1, skipped 1.");
});

test("a large list is sent in parts, and an uncertain part is not repeated", async () => {
  const masters = Array.from({ length: 600 }, (_, index) => missing(`row-${index}`, "Orange"));
  const sizes = (calls: Call[]) => calls.map(({ payload }) => (payload.fills as Fill[]).length);

  const complete = await run("bulk", { masters, target: CLIENT });
  assert.deepEqual(sizes(complete.calls), [250, 250, 100]);
  assert.equal(new Set(complete.calls.flatMap(({ payload }) =>
    (payload.fills as Fill[]).map(fill => fill.master_id))).size, 600);
  assert.equal(complete.info, "done: updated 600.");

  const uncertain = await run("bulk", {
    masters,
    target: CLIENT,
    answer: (_call, index) => index === 0
      ? { filled_count: 250, skipped_count: 0 }
      : createAppError("catalog.update.unconfirmed"),
  });
  assert.deepEqual(sizes(uncertain.calls), [250, 250]);
  assert.equal(uncertain.error, "unconfirmed");
  assert.equal(uncertain.info, null);
  assert.equal(uncertain.reloads, 1);
});

test("an uncertain save is not reported as failed", async () => {
  const lost = () => createAppError("catalog.update.unconfirmed");
  const single = await run("save", { masters: [orange], target: CLIENT, answer: lost });
  assert.equal(single.calls.length, 1);
  assert.equal(single.error, "unconfirmed");
  const bulk = await run("bulk", {
    masters: [orange], drafts: { orange: "#0a0b0c" }, target: CLIENT, answer: lost,
  });
  assert.equal(bulk.calls.length, 1);
  assert.equal(bulk.error, "unconfirmed");
  const refused = await run("save", {
    masters: [orange], target: CLIENT, answer: () => createAppError("common.not_found"),
  });
  assert.equal(refused.error, "not saved");
});
