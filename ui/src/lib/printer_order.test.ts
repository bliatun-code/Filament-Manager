import assert from "node:assert/strict";
import test from "node:test";
import { applyPrinterOrder, printerOrderKey, readPrinterOrder, savePrinterOrder } from "./printer_order";

const target = {
  clientReadOnly: true, clientHostBaseUrl: "http://workshop.local:4278",
  clientLibraryId: "workshop", clientTargetGeneration: 2,
};

test("display order stays with the exact host, library and generation", () => {
  const stored = new Map<string, string>();
  const storage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  };
  const key = printerOrderKey(target)!;
  assert.ok(savePrinterOrder(key, ["p3", "p1"], storage));
  for (const change of [
    { clientHostBaseUrl: "http://other.local:4278" }, { clientLibraryId: "other" },
    { clientTargetGeneration: 4 }, { clientReadOnly: false },
  ]) {
    const other = printerOrderKey({ ...target, ...change });
    assert.ok(other);
    assert.deepEqual(readPrinterOrder(other, storage), []);
  }
  for (const change of [
    { clientHostBaseUrl: " " }, { clientLibraryId: null }, { clientTargetGeneration: null },
    { clientTargetGeneration: -1 }, { clientTargetGeneration: 0.5 },
  ]) assert.equal(printerOrderKey({ ...target, ...change }), null);
  assert.ok(printerOrderKey({ ...target, clientReadOnly: false, clientHostBaseUrl: null, clientTargetGeneration: 0 }));
  assert.deepEqual(readPrinterOrder(key, storage), ["p3", "p1"]);
  assert.ok(savePrinterOrder(key, [], storage));
  assert.deepEqual(readPrinterOrder(key, storage), []);
});

test("renames keep position, deleted IDs disappear and new printers follow in source order", () => {
  const rows = ["p1", "p2", "p3", "p4"].map(id => ({
    printer: { id, name: id === "p1" ? "Borealis" : "Aurora" }, slots: [id],
  }));
  const order = ["p3", "removed", "p1"];
  const displayed = applyPrinterOrder(rows, order);
  assert.deepEqual(displayed, [rows[2], rows[0], rows[1], rows[3]]);
  assert.equal(displayed[1], rows[0]);
  assert.deepEqual(rows.map(row => row.printer.id), ["p1", "p2", "p3", "p4"]);
  assert.deepEqual(applyPrinterOrder(rows.map(row => row.printer), order), displayed.map(row => row.printer));
  assert.equal(applyPrinterOrder(rows, []), rows);
});

test("invalid or inaccessible local preferences leave the library order intact", () => {
  for (const raw of ["{", '{"value":["p1"],"version":2}', ...[null, {}, [" "], ["p1", 42], ["a","a"]]
    .map(value => JSON.stringify({ version: 1, value }))]) {
    assert.deepEqual(readPrinterOrder("test", { getItem: () => raw, setItem: assert.fail }), []);
  }
  const unavailable = () => { throw new Error("storage unavailable"); };
  const storage = { getItem: unavailable, setItem: unavailable };
  assert.deepEqual(readPrinterOrder("test", storage), []);
  assert.equal(savePrinterOrder("test", ["p1"], storage), false);
  assert.equal(savePrinterOrder("test", ["a".repeat(16384)], { getItem: () => null, setItem: assert.fail }), false);
});
