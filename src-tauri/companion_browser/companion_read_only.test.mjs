import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createCompanionApiClient } from "./companion_api_client.js";
import {
  CHANGING_ACTIONS,
  INFORMATIVE_FORMS,
  renderReadOnlyNotice,
} from "./companion_read_only.js";
import { createInitialCompanionState } from "./session_state.js";

const routedActions = (file) => [
  ...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/action === "([^"]+)"/g),
].map((match) => match[1]);

// Actions that only show something. A new action belongs here or among the
// changing ones, so it cannot appear for read-only devices unnoticed.
const VIEWING_ACTIONS = [
  "refresh",
  "show-more-inventory",
  "show-more-loans",
  "show-more-printer-picker",
  "show-more-loan-picker",
  "set-root-flow",
  "focus-printer-slot",
  "set-filament-ownership",
  "set-filament-source",
  "set-catalog-filter",
  "select-master",
  "set-wishlist-filter",
  "set-theme-mode",
  "set-locale",
  "select-printer",
  "close-detail",
  "return-from-detail",
  "close-task-sheet",
  "open-current-detail",
  "clear-inventory-search",
  "show-all-loans",
  "set-loan-status",
  "select-spool",
  "inspect-slot-spool",
  "open-loan-spool",
];

test("every routed action is either viewing or changing", () => {
  const routed = routedActions("./companion_click_router.js").sort();
  assert.deepEqual([...VIEWING_ACTIONS, ...CHANGING_ACTIONS].sort(), routed);
});

test("forms kept for read-only devices are real forms", () => {
  const forms = new Set(routedActions("./companion_submit_router.js"));
  for (const form of INFORMATIVE_FORMS) assert.ok(forms.has(form), form);
});

function client(responses) {
  const session = createInitialCompanionState();
  session.csrfToken = "csrf";
  const calls = [];
  const api = createCompanionApiClient({
    session,
    async fetchImpl(url) {
      calls.push(url);
      const [status, body, readOnly] = responses.shift();
      return new Response(JSON.stringify(body), {
        status,
        headers: readOnly === undefined ? {} : { "x-fm-read-only": readOnly ? "1" : "0" },
      });
    },
  });
  return { api, calls, session };
}

test("access follows the latest answer from the Host", async () => {
  const { api, session } = client([
    [200, [], true],
    [200, [], false],
  ]);
  await api.fetchJson("/api/v1/loans");
  assert.equal(session.readOnly, true);
  await api.fetchJson("/api/v1/loans");
  assert.equal(session.readOnly, false);
});

test("an answer that does not depend on the device leaves its access alone", async () => {
  const { api, session } = client([
    [200, [], true],
    [200, { ok: true }],
    [200, { ok: true, authenticated: true }],
    [200, [], false],
    [200, { ok: true }],
  ]);
  await api.fetchJson("/api/v1/loans");
  await api.fetchJson("/api/v1/health");
  await api.fetchJson("/api/v1/auth/session");
  assert.equal(session.readOnly, true);
  await api.fetchJson("/api/v1/loans");
  await api.fetchJson("/api/v1/health");
  assert.equal(session.readOnly, false);
});

test("a refused change is explained and never sent again", async () => {
  const { api, calls, session } = client([
    [403, { ok: false, code: "companion.read_only", message: "" }, true],
  ]);
  await assert.rejects(
    api.fetchJson("/api/v1/spools/one/weight", { method: "POST", body: "{}" }),
    (error) => error.code === "companion.read_only" && /read-only access/.test(error.message),
  );
  assert.deepEqual(calls, ["/api/v1/spools/one/weight"]);
  assert.equal(session.readOnly, true);
});

test("the notice shows only for a signed-in read-only device", () => {
  const show = (state) => renderReadOnlyNotice({ locale: "en", ...state }, String);
  assert.match(show({ apiReady: true, readOnly: true }), /read-only access/);
  assert.equal(show({ apiReady: true, readOnly: false }), "");
  assert.equal(show({ apiReady: false, readOnly: true }), "");
});
