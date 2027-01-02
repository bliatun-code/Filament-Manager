import assert from "node:assert/strict";
import test from "node:test";
import { planKey } from "./inventory_plate_plan";
import { projectSummary } from "./project_library";
import { nameSearch } from "./name_search";
import { projectTitle, readProjectName, saveProjectName } from "./project_name";

test("a local project name follows the model across rounds without changing printer identity", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  const project = { filename: "nano_natale.gcode.3mf", printer: null, plates: [], digest: "a".repeat(64) };
  const model = { scope: "local", project, saved: 123, archived: true };
  const key = planKey(model.scope, project.digest);
  assert.ok(saveProjectName(key, "  Julenissen 🎅  ", storage));
  assert.equal(readProjectName(planKey("other", project.digest), storage), "");
  assert.equal(readProjectName(planKey("local", "f".repeat(64)), storage), "");
  const summary = projectSummary(model, storage);
  assert.equal(summary.displayName, "Julenissen 🎅");
  assert.equal(summary.project.filename, "nano_natale.gcode.3mf");
  assert.equal(summary.updated, 123);
  assert.equal(projectTitle(project.filename, summary.displayName), "Julenissen 🎅");
  const names = project.filename + " " + summary.displayName + " Verksted P1S";
  for (const term of ["NISSEN", "NANO NATALE", "nano_natale.gcode.3mf", " p1s  nissen nano"]) {
    assert.ok(nameSearch(term, [names])(names), term);
  }
  for (const term of ["other", "nissen x1c"]) assert.equal(nameSearch(term, [names])(names), false, term);
  assert.equal(saveProjectName(key, "a".repeat(81), storage), false);
  assert.equal(saveProjectName(key, "a\nb", storage), false);
  assert.equal(saveProjectName(key, "", { ...storage, setItem() { throw new Error("Quota"); } }), false);
  assert.equal(readProjectName(key, storage), "Julenissen 🎅");
  assert.ok(saveProjectName(key, "", storage));
  assert.equal(projectSummary(model, storage).displayName, "");
  assert.equal(projectTitle(project.filename), "nano natale");
});
