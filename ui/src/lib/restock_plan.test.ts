import assert from "node:assert/strict";
import test from "node:test";
import { matchRestockPurchases, readOpenPurchases } from "./restock_purchases";
import { buildRestockPlan, readRestockPlan } from "./restock_plan";
import type { FilamentConsumptionRow, SpoolWithMasterRow } from "./tauri_client";

const product = { vendor: "A", material: "PLA", filament_name: "Basic", color_name: "Blue", hex_color: "#0055ff" };
const usage: FilamentConsumptionRow = { ...product, used_grams: 300, jobs: 1, ownership_type: "OWNED" };
function roll(id: string, remaining_g: number | null, status = "IN_STOCK", ownership_type = "OWNED"): SpoolWithMasterRow {
  return {
    spool: { id, master_id: "m", status, ownership_type, remaining_g },
    master: { id: "m", ...product, default_weight: 1000 },
  };
}

test("planner pools exact owned products across printers, excluding absent, loaned and borrowed stock", () => {
  const plan = buildRestockPlan([
    usage, { ...usage, printer_id: "other", hex_color: "#0055FF" },
    { ...usage, vendor: "B" }, { ...usage, ownership_type: "BORROWED_IN" },
    { ...usage, used_grams: 0, vendor: "C" },
  ], [roll("a", 100), roll("b", 200, "ASSIGNED"), roll("c", 900, "BORROWED"),
    roll("d", 700, "IN_STOCK", "BORROWED_IN"), roll("e", 900, "LOST"), roll("f", 900, "EMPTY")]);
  assert.deepEqual(plan.map(row => [row.product.vendor, row.grams, row.used, row.days, row.shortage]), [
    ["B", 0, 300, 0, 300], ["A", 300, 600, 15, 300],
  ]);
});

test("unknown stock is not zero and sufficient stock has no shortage", () => {
  const full = roll("a", 600);
  assert.equal(buildRestockPlan([usage], [full])[0].shortage, 0);
  for (const grams of [null, -1, NaN]) {
    const [row] = buildRestockPlan([usage], [full, roll("b", grams)]);
    assert.equal(row.days, null);
    assert.equal(row.shortage, null);
  }
  assert.deepEqual(buildRestockPlan([], [full]), []);
});

const target = { mode:"CLIENT", host_base_url:"http://host", client_auth_paired:true, library_id:"a", target_generation:3 };
const revisions = { inventory: 1, catalog: 2, loans: 3, jobs: 4, printers: 5, wishlist: 6 };
const deps: NonNullable<Parameters<typeof readRestockPlan>[2]> = {
  status: async () => target,
  purchases: async () => [],
  revisions: async () => revisions,
  report: async (_, period, kind) => {
    assert.equal(kind, "summary");
    return { period, total_used_g:300, owned_used_g:300, borrowed_in_used_g:0, total_jobs:1, successful_jobs:1,
      failed_jobs:0, printer_usage:[], filament_consumption:[usage] };
  },
  page: async (readTarget, offset) => {
    assert.deepEqual(readTarget, {base_url:"http://host", expected_library_id:"a", target_generation:3});
    return { revisions:[1,2], groups:2, visible:2, total:2, borrowed:0,
      cards:[{count:1, remaining:100, rows:[roll(String(offset),100)]}] };
  },
};

test("planner requires complete pages, stable revisions and the original library generation", async () => {
  const signal = new AbortController().signal;
  assert.equal((await readRestockPlan(target, signal, deps))?.items[0].shortage, 100);
  assert.equal(await readRestockPlan(target, signal, { ...deps, page: async () => null }), null);
  assert.equal(await readRestockPlan(target, signal, { ...deps, page: (t) => deps.page(t, 0) }), null);
  let check = 0;
  assert.equal(await readRestockPlan(target, signal, { ...deps,
    status: async () => ({ ...target, target_generation: 3 + check++ }) }), null);
  let revision = 0;
  assert.equal(await readRestockPlan(target, signal, { ...deps,
    revisions: async () => ({ ...revisions, jobs: 4 + revision++ }) }), null);
});

const order = { ...product, id: "one", status: "ON_ORDER", quantity: 2, created_at: "", updated_at: "" };

test("incoming rolls and wishlist counts stay separate from stock and match by master or normalized identity", () => {
  const plan = buildRestockPlan([usage, { ...usage, vendor:"B" }], [roll("a", 100)]);
  const rows = matchRestockPurchases(plan, [
    { ...order, master_id:"m", color_name:"Renamed" },
    { ...order, id:"two", vendor:" a ", quantity:1 },
    { ...order, id:"three", status:"WISHLIST", quantity:4 },
    { ...order, id:"received", status:"RECEIVED" },
  ]);
  const matched = rows.find(row => row.product.vendor === "A")!;
  assert.deepEqual(matched.purchase, {ordered:3, wished:4});
  assert.equal(matched.shortage, 200);
  assert.equal(rows.find(row => row.product.vendor === "B")?.purchase, undefined);
  assert.equal(matchRestockPurchases(plan, null)[0].candidate, null);
});

test("ambiguous shade names never double-count one purchase", () => {
  const plan = buildRestockPlan([usage, { ...usage, hex_color:"#00AAFF" }], [roll("a", 100)]);
  const rows = matchRestockPurchases(plan, [{ ...order, master_id:"m" }]);
  assert.equal(rows.filter(row => row.purchase).length, 1);
  assert.ok(rows.every(row => !row.candidate));
});

test("open purchases load every page and reject repeated IDs", async () => {
  const readTarget = { base_url:"http://host", expected_library_id:"a", target_generation:3 };
  const signal = new AbortController().signal;
  const page: NonNullable<Parameters<typeof readOpenPurchases>[2]> = async (target, query) => {
    assert.deepEqual(target, readTarget);
    const { offset, status } = query;
    return { offset, matched:status === "ON_ORDER" ? 2 : 1,
      summary:{all:3, onOrder:2, wishlist:1, received:0},
      rows:[{ ...order, status, id:status + offset }] };
  };
  const rows = await readOpenPurchases(readTarget, signal, page);
  assert.deepEqual(rows?.map(row => row.id), ["ON_ORDER0", "ON_ORDER1", "WISHLIST0"]);
  assert.equal(await readOpenPurchases(readTarget, signal, async (target, query) => ({
    ...(await page(target,query))!, rows:[order],
  })),null);
});
