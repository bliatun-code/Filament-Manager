import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createVisualQaFixture } from "../../../scripts/create-visual-qa-fixture.mjs";
import { buildUiBrowserPerformanceFixture, resolveUiBrowserPerformanceInvoke } from "../../../scripts/ui-browser-performance-probe.mjs";
import { createUiViteServer, installTauriFixtureBridge } from "../../../scripts/run-data-backed-accessibility.mjs";
import { cleanupVisualQaDatabase } from "../../../scripts/visual-qa-db.mjs";

test("Color Studio keeps exploration local, saves a new unsliced project and reopens its copy", async t => {
  const generated = createVisualQaFixture();
  t.after(() => cleanupVisualQaDatabase(generated.outputPath));
  const fixture = buildUiBrowserPerformanceFixture(generated.outputPath);
  const base = fixture.spoolRows[0];
  const shades = ["#000000", "#C12E1F", "#FFFFFF", "#3F8E43", "#124A99", "#FFCC20", "#CC3344", "#B2E3BB"];
  fixture.spoolRows = shades.map((hex_color, i) => ({
    master: { ...base.master, hex_color, id: "color" + i, material: "PLA", filament_name: "PLA Matte", color_name: hex_color },
    spool: { ...base.spool, id: "roll-" + i, master_id: "color" + i, remaining_g: 150 + i, initial_weight_g: 1000, status: "IN_STOCK" },
  }));
  const server = await createUiViteServer({ configFile: resolve("ui/vite.config.ts"), root: resolve("ui"),
    logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  t.after(() => server.close());
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  page.setDefaultTimeout(12000);
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  const file = (name: string, data: string) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(data) });
  const preview = (data: string, color: string) => ({
    digest: createHash("sha256").update(data).digest("hex"), printer: "Bambu Lab A1 0.4 nozzle", cover: "stale",
    plates: [{ index: 1, parts: 1, name: "Deck", image: null, exportKey: (data === "odd" ? "b" : "a").repeat(64),
      grams: data === "slice" ? 10 : null, seconds: data === "slice" ? 120 : null,
      materials: [color, "#C12E1F"].map((hex, i) => ({ id: i + 1, color: hex, material: "PLA", grams: data === "slice" ? 5 : null })) }],
  });
  let previous: { id: string; model: string; original: string } | undefined;
  const calls: { command: string }[] = [];
  const writes: string[] = [];
  await installTauriFixtureBridge(page, fixture, calls, (data, command, payload) => {
    if (command === "get_project_capture") return false;
    if (command === "project_library_exchange") {
      const { request } = payload;
      const revisions: Record<string, number> = {};
      if (request.op === "save") {
        for (const entry of request.entries) {
          if (entry.model) {
            writes.push(entry.id);
            previous = entry;
          }
          revisions[entry.id] = entry.expected + 1;
        }
      }
      return { rows: [], revisions, more: false, original: request.op === "original" ? previous?.original : null, trash_supported: true };
    }
    if (command === "inspect_bambu_project") return preview(payload.data, payload.color);
    return resolveUiBrowserPerformanceInvoke(data, command, payload);
  });
  // Exercise the typed IPC boundary in the webview. The native tests cover ZIP parsing.
  await page.addInitScript({ content: `(() => {
    let bridge = window.__TAURI__;
    let hex = "#000000";
    const api = { invoke: async (cmd, body, options) => {
      if (cmd === "download_project_model") {
        const [stem, data] = new TextDecoder().decode(body).split(String.fromCharCode(0));
        if (data !== "copy") throw new Error("Wrong model bytes");
        return stem + ".3mf";
      }
      if (cmd === "color_studio_mesh") {
        if (options.headers["x-fm-plate"] !== "1") throw new Error("Wrong plate");
        const bytes = new ArrayBuffer(80);
        const view = new DataView(bytes);
        for (let i = 0; i < 2; i++) {
          const shift = i * 8;
          new Float32Array(bytes, i * 40, 9).set([shift,0,0,shift+7,0,0,shift,5,4]);
          view.setUint32(i * 40 + 36, i + 1, true);
        }
        return bytes;
      }
      if (cmd === "color_studio_copy") {
        hex = JSON.parse(options.headers["x-fm-colors"])["1"];
        return new TextEncoder().encode("copy").buffer;
      }
      if (cmd === "inspect_bambu_project") {
        const data = new TextDecoder().decode(body);
        return bridge.invoke(cmd, { data, color: data === "copy" ? hex : "#000000" });
      }
      return bridge.invoke(cmd, body, options);
    } };
    Object.defineProperty(window, "__TAURI__", { configurable: true, get: () => api, set: value => { bridge = value; } });
  })();` });
  await page.goto("http://127.0.0.1:" + address.port + "/?bfm_locale=en");
  await page.getByRole("navigation").getByRole("button", { name: "Projects", exact: true }).click();
  const launch = page.getByRole("button", { name: "Color Studio", exact: true });
  await launch.click();
  const studio = page.getByRole("dialog", { name: "Color Studio" });
  await studio.getByTestId("studio-file").setInputFiles(file("Export.gcode.3mf", "slice"));
  await studio.getByRole("alert").waitFor();
  await studio.getByTestId("studio-file").setInputFiles(file("Boat.3mf", "model"));
  await studio.locator("canvas").waitFor();
  await studio.getByText("No sliced estimates").waitFor();
  const enough = studio.getByRole("checkbox", { name: /enough/ });
  assert.equal(await enough.isEnabled(), false);
  await studio.getByTestId("studio-slice").setInputFiles(file("Other.gcode.3mf", "odd"));
  await studio.getByText(/Choose a matching/).waitFor();
  await studio.getByTestId("studio-slice").setInputFiles(file("Boat.gcode.3mf", "slice"));
  await enough.check();
  const lock = studio.getByRole("button", { name: "Lock color · 1", exact: true });
  await lock.click();
  await studio.getByRole("button", { name: "Inspire me" }).click();
  assert.match(await studio.getByTestId("studio-color-1").innerText(), /#000000/);
  await studio.getByRole("button", { name: "Unlock color · 1" }).click();
  await studio.getByRole("button", { name: "Original", exact: true }).click();
  await studio.locator('.studio-swatches button[title^="#CC3344"]').click();
  await studio.getByRole("button", { name: "Compare" }).click();
  const variantName = studio.getByPlaceholder("Palette name");
  const saveVariant = studio.getByRole("button", { name: "Save", exact: true });
  await variantName.fill("Berry");
  await saveVariant.click();
  await studio.getByRole("button", { name: "Berry", exact: true }).waitFor();
  await variantName.fill("Draft");
  await studio.getByRole("button", { name: "Remove · Berry", exact: true }).click();
  await studio.getByText("Saved variants · 0/24", { exact: true }).waitFor();
  assert.equal(await variantName.inputValue(), "Draft", "removing a variant keeps the name being typed");
  for (let i = 1; i <= 24; i++) {
    await variantName.fill("Shade " + i);
    await variantName.press("Enter");
  }
  await studio.getByText("Saved variants · 24/24", { exact: true }).waitFor();
  await variantName.fill("One more");
  assert.equal(await saveVariant.isDisabled(), true, "a full list stops the save before it fails");
  for (const [width, height] of [[390,760], [1024,650], [1280,820]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await studio.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await studio.locator("canvas").evaluate(el => el.clientHeight >= 320));
  }
  const filename = "Boat - CS-" + createHash("sha256").update("copy").digest("hex").slice(0, 12) + ".3mf";
  await studio.getByRole("button", { name: "Save 3MF to Downloads" }).click();
  await studio.getByRole("status").filter({ hasText: filename }).waitFor();
  assert.equal(writes.length, 0);
  await studio.getByTestId("studio-plan").click();
  await page.getByTestId("project-plates").waitFor();
  assert.equal(writes.length, 1);
  assert.ok(previous?.original);
  const saved = JSON.parse(previous.model).project;
  assert.equal(saved.filename, filename);
  assert.equal(JSON.parse(previous.original).name, filename);
  assert.equal(saved.plates[0].materials[0].color, "#CC3344");
  assert.equal(saved.plates[0].grams, null);
  assert.equal(saved.cover, null);
  assert.equal(saved.plates[0].exportKey, "a".repeat(64));
  assert.match(saved.plates[0].image, /^iVBORw0KGgo/);
  // Comparison is still enabled. The saved thumbnail must have the new
  // paint across both parts, with no black triangles from the original.
  const pixels = await page.evaluate(async (png: string) => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let red = 0, black = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue;
      if (data[i] > data[i + 1] * 2) red++;
      if (data[i] < 40) black++;
    }
    return { red, black };
  }, saved.plates[0].image);
  assert.ok(pixels.red > 100);
  assert.equal(pixels.black, 0);
  await launch.click();
  await studio.getByTestId("studio-color-1").getByText("#CC3344").waitFor();
  await studio.getByRole("button", { name: "AMS Studio", exact: true }).click();
  await page.getByTestId("ams-studio").waitFor();
  assert.equal(writes.length, 1);
  assert.deepEqual(errors, []);
});
