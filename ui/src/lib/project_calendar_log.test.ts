import assert from "node:assert/strict";
import test from "node:test";
import { readCalendarLog } from "./project_calendar_log";

const source = { clientReadOnly: true, clientHostWritePaired: true, clientHostDeviceName: "Workroom",
  clientHostBaseUrl: "https://host.test", clientLibraryId: "library", clientTargetGeneration: 3 };
function inputs() {
  let current = { ...source };
  let reads = 0;
  const readers = {
    library: async () => current,
    printers: async () => ({ source: "LIVE" as const, printers: [
      { printer: { name: "Desk", model: "Bambu Lab P1S", id: "p" } },
    ] }),
    printer: async (target: typeof source & { client: boolean }, id: string, _: undefined, history: boolean) => {
      reads++;
      assert.equal(id, "p");
      assert.equal(target.client, true);
      assert.equal(target.clientHostBaseUrl, source.clientHostBaseUrl);
      assert.equal(history, true);
      return { tls_trust_state: "TRUSTED", runs: [] };
    },
  };
  return { readers, count: () => reads, change: (patch: Partial<typeof source>) => { current = { ...current, ...patch }; } };
}
type Readers = NonNullable<Parameters<typeof readCalendarLog>[1]>;

test("calendar reads only the paired, live host and drops results after a target switch", async () => {
  const sample = inputs();
  const logs = await readCalendarLog(source, sample.readers as unknown as Readers);
  assert.equal(logs.logs[0].printer, "Desk");
  assert.equal(logs.logs[0].printerId, "p");
  for (const patch of [{ clientHostBaseUrl: "https://other.test" }, { clientLibraryId: "new" },
    { clientReadOnly: false }, { clientTargetGeneration: 4 }, { clientHostWritePaired: false }]) {
    const state = inputs();
    state.change(patch);
    await assert.rejects(readCalendarLog(source, state.readers as unknown as Readers), /changed/);
    assert.equal(state.count(), 0);
  }
  const original = sample.readers.printer;
  sample.readers.printer = async (...args) => {
    sample.change({ clientTargetGeneration: 4 });
    return original(...args);
  };
  await assert.rejects(readCalendarLog(source, sample.readers as unknown as Readers), /changed/);
});

test("a cached overview never leads to a live history query or a local fallback", async () => {
  const sample = inputs();
  const readers = { ...sample.readers, printers: async () => ({ source: "CACHE", printers: [] }) };
  await assert.rejects(readCalendarLog(source, readers as unknown as Readers), /live snapshot/);
  assert.equal(sample.count(), 0);
});
