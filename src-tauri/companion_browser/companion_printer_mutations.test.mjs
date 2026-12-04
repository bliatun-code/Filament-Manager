import test from "node:test";
import assert from "node:assert/strict";

import { createCompanionPrinterMutations } from "./companion_printer_mutations.js";

function createHarness(overrides = {}) {
  const state = {
    csrfToken: "csrf-token",
    activeTaskSheet: null,
    pendingPrinterSlotTarget: { slotId: "slot-1" },
    printerSpoolSearch: "pla",
    ...overrides.state,
  };
  const fetchCalls = [];
  const statusCalls = [];
  const busyCalls = [];
  let refreshCount = 0;
  let renderCount = 0;

  const mutations = createCompanionPrinterMutations({
    state,
    fetchJson:
      overrides.fetchJson ??
      (async (path, init) => {
        fetchCalls.push({ path, init });
        return {};
      }),
    refreshOverview: async () => {
      refreshCount += 1;
    },
    setBusy: (busy) => busyCalls.push(busy),
    setStatus: (message, tone) => statusCalls.push({ message, tone }),
    render: () => {
      renderCount += 1;
    },
    clearDetailFeedback: () => {},
    setDetailFeedback: () => {},
    tr: (_key, fallback) => fallback,
    findSpoolRow: (spoolId) =>
      overrides.spoolRows?.find((row) => row.spool.id === spoolId) ?? null,
  });

  return {
    state,
    mutations,
    fetchCalls,
    statusCalls,
    busyCalls,
    get refreshCount() {
      return refreshCount;
    },
    get renderCount() {
      return renderCount;
    },
  };
}

test("loading, replacing and clearing any roll send one weight-free guarded operation", async () => {
  for (const [mode, currentSpoolId, targetSpoolId] of [
    ["assign", null, "copper"], ["assign", "mint", "copper"], ["clear", "mint", null],
  ]) {
    const harness = createHarness();
    const operation = { type: "printer-slot-change", mode, printerId: "printer/a", slotId: "slot 4", currentSpoolId, targetSpoolId };
    await Promise.all([
      harness.mutations.submitPrinterSlotOperation(null, operation),
      harness.mutations.submitPrinterSlotOperation(null, operation),
    ]);
    assert.equal(harness.fetchCalls.length, 1);
    assert.equal(harness.fetchCalls[0].path, "/api/v1/printers/printer%2Fa/slots/slot%204/operation");
    assert.deepEqual(JSON.parse(harness.fetchCalls[0].init.body), {
      expected_current_spool_id: currentSpoolId, target_spool_id: targetSpoolId,
      outgoing_measured_total_g: null, incoming_measured_total_g: null,
    });
    assert.equal(harness.refreshCount, 1);
    assert.equal(harness.state.pendingPrinterSlotTarget, null);
    assert.equal(harness.statusCalls.at(-1)?.tone, "success");
    assert.deepEqual(harness.busyCalls, [true, false]);
  }
});

test("failed slot replacement keeps the picker available", async () => {
  const harness = createHarness({
    state: { activeTaskSheet: { type: "printer-picker" } },
    fetchJson: async () => { throw new Error("slot changed"); },
  });
  const operation = { type: "printer-slot-change", mode: "assign", printerId: "p", slotId: "s", currentSpoolId: "mint", targetSpoolId: "copper" };
  await harness.mutations.submitPrinterSlotOperation(null, operation);
  assert.equal(harness.refreshCount, 0);
  assert.equal(harness.state.activeTaskSheet.type, "printer-picker");
  assert.equal(harness.statusCalls.at(-1)?.message, "slot changed");
});

test("Update weight sends the measured gross weight and the displayed roll to its slot", async () => {
  const harness = createHarness({ state: { activeTaskSheet: {
    type: "printer-weight", mode: "update", printerId: "p", slotId: "s", currentSpoolId: "copper",
  } } });
  await harness.mutations.submitPrinterSlotOperation("900");
  assert.equal(harness.fetchCalls.length, 1);
  assert.equal(harness.fetchCalls[0].path, "/api/v1/printers/p/slots/s/operation");
  assert.deepEqual(JSON.parse(harness.fetchCalls[0].init.body), {
    expected_current_spool_id: "copper", target_spool_id: "copper",
    outgoing_measured_total_g: null, incoming_measured_total_g: 900,
  });
  assert.equal(harness.state.activeTaskSheet, null);
});

test("manual update rejects empty, fractional, unsafe and non-decimal weights", async () => {
  for (const value of ["", "1e3", "2.5", "9007199254740992"]) {
    const harness = createHarness({ state: { activeTaskSheet: {
      type: "printer-weight", mode: "update", printerId: "p", slotId: "s", currentSpoolId: "copper",
    } } });
    await harness.mutations.submitPrinterSlotOperation(value);
    assert.equal(harness.fetchCalls.length, 0);
    assert.equal(harness.statusCalls.at(-1)?.tone, "error");
  }
});
