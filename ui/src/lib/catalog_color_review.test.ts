import assert from "node:assert/strict";
import test from "node:test";
import {
  catalogColorReviewErrorText,
  findAutoFilledColors,
  listAutoFilledColors,
  releaseAutoFilledColors,
} from "./catalog_color_review";
import type { CatalogWriteTarget } from "./catalog_writes";
import { createAppError } from "./error_text";
import type { CatalogRowValues, EditedCatalogColor } from "./tauri_catalog_client";

const LOCAL: CatalogWriteTarget = { clientReadOnly: false };
const CLIENT: CatalogWriteTarget = {
  clientReadOnly: true, clientHostBaseUrl: "http://host-a", clientLibraryId: "library-a", clientTargetGeneration: 4,
};
const HOST = { base_url: "http://host-a", expected_library_id: "library-a", expected_target_generation: 4 };
const ORANGE = "#F97316";

function row(
  master_id: string,
  saved_at: string,
  current: Partial<CatalogRowValues> = {},
  released: Partial<CatalogRowValues> | null = {},
): EditedCatalogColor {
  const values = {
    vendor: "eSUN", hex_color: ORANGE, product_url: null, default_weight: 1000, is_discontinued: false, ...current,
  };
  return {
    master_id, saved_at, material: "PLA", filament_name: "PLA+", color_name: `Orange ${master_id}`,
    current: values, released: released && { ...values, ...released },
  };
}

type Call = { command: string; payload: Record<string, unknown> };
// The app keeps the first runtime it finds, so every run shares this one.
let answer: (call: Call, index: number) => unknown;
let calls: Call[] = [];
Object.assign(globalThis, { window: { __TAURI__: { invoke: async (command: string, payload: Record<string, unknown>) => {
  calls.push({ command, payload });
  return answer(calls.at(-1)!, calls.length - 1);
} } } });
function runtime(next: typeof answer) {
  calls = [];
  answer = next;
}

test("only suggested colors that were saved together are reviewed", () => {
  const found = findAutoFilledColors([
    row("a", "2026-08-27 22:28:39"),
    row("b", "2026-08-27 22:28:39"),
    // A run over the network takes longer for each row.
    row("c", "2026-08-27 22:28:41"),
    row("own-color", "2026-08-27 22:28:39", { hex_color: "#010203" }),
    row("alone", "2026-08-27 22:28:44"),
    row("unreadable-time", "never"),
  ]);
  assert.deepEqual(found.map(item => item.master_id), ["a", "b", "c"]);
});

test("one suggested color beside other edits is not reviewed", () => {
  assert.deepEqual(findAutoFilledColors([
    row("suggested", "2026-08-27 22:28:39"),
    row("own-color", "2026-08-27 22:28:39", { hex_color: "#010203" }),
  ]), []);
  assert.deepEqual(findAutoFilledColors([]), []);
});

test("releasing some of the rows keeps the others in the review", () => {
  const saved = "2026-08-27 22:28:39";
  const left = [row("next-to-it", "2026-08-27 22:28:41"), row("alone", "2026-08-27 22:28:44")];
  assert.deepEqual(findAutoFilledColors(left), []);
  assert.deepEqual(findAutoFilledColors(left, [saved, "never"]).map(item => item.master_id), ["next-to-it"]);
});

test("rows that lose more than the color come first", () => {
  const saved = "2026-08-27 22:28:39";
  const found = findAutoFilledColors([
    row("a", saved, {}, { hex_color: "#111111", product_url: "https://example.invalid" }),
    row("b", saved),
    row("c", saved, {}, { default_weight: 750 }),
    row("d", saved, {}, null),
    row("e", saved, {}, { is_discontinued: true }),
  ]);
  assert.deepEqual(found.map(item => item.master_id), ["c", "d", "e", "a", "b"]);
});

test("the library the user sees is read and changed", async () => {
  const saved_at = "2026-08-27 22:28:39";
  const rows = [row("a", saved_at), row("b", saved_at)];
  const refs = [{ master_id: "a", saved_at }, { master_id: "b", saved_at }];
  for (const [target, payload, list, release] of [
    [LOCAL, {}, "list_edited_catalog_colors", "release_edited_catalog_colors"],
    [CLIENT, { target: HOST }, "list_library_sync_host_edited_catalog_colors",
      "release_library_sync_host_edited_catalog_colors"],
  ] as const) {
    runtime(({ command }) => command === list
      ? { rows, released_times: [] } : { released_count: 1, skipped_count: 1 });
    assert.deepEqual(await listAutoFilledColors(target), rows);
    assert.deepEqual(await releaseAutoFilledColors(target, rows), { released_count: 1, skipped_count: 1 });
    assert.deepEqual(calls.map(call => ({ ...call, payload: call.payload ?? {} })), [
      { command: list, payload },
      { command: release, payload: { ...payload, rows: refs } },
    ]);
    runtime(() => ({ rows: rows.slice(1), released_times: [saved_at] }));
    assert.deepEqual(await listAutoFilledColors(target), rows.slice(1), "the row that is left can still be chosen");
  }
  runtime(() => rows);
  await assert.rejects(listAutoFilledColors({ clientReadOnly: true }));
  await assert.rejects(releaseAutoFilledColors({ clientReadOnly: true }, rows));
  assert.deepEqual(calls, [], "a Client without a Host never uses its own copy");
});

test("a long release is split and stops at the first uncertain answer", async () => {
  const rows = Array.from({ length: 600 }, (_, index) => row(String(index), "2026-08-27 22:28:39"));
  const sizes = () => calls.map(call => (call.payload.rows as unknown[]).length);
  runtime(call => ({ released_count: (call.payload.rows as unknown[]).length, skipped_count: 0 }));
  assert.deepEqual(await releaseAutoFilledColors(LOCAL, rows), { released_count: 600, skipped_count: 0 });
  assert.deepEqual(sizes(), [250, 250, 100]);

  runtime((_, index) => {
    if (index === 1) throw createAppError("catalog.update.unconfirmed");
    return { released_count: 250, skipped_count: 0 };
  });
  await assert.rejects(releaseAutoFilledColors(CLIENT, rows));
  assert.deepEqual(sizes(), [250, 250]);
});

test("each failure is explained", () => {
  const t = (_key: string, fallback?: string) => fallback ?? "";
  const text = (code: string) => catalogColorReviewErrorText(createAppError(code as never), t as never);
  assert.match(text("catalog.swatches.host_unsupported"), /Update Filament Manager on the Host/);
  assert.match(text("catalog.update.unconfirmed"), /did not confirm/);
  assert.ok(catalogColorReviewErrorText(new Error("anything"), t as never));
});
