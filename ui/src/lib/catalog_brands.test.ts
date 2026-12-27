import assert from "node:assert/strict";
import test from "node:test";
import {
  addCatalogBrand,
  catalogBrandErrorText,
  listCatalogBrands,
  previewCatalogBrand,
} from "./catalog_brands";
import { appErrorCode, createAppError } from "./error_text";

const calls: Array<[string, unknown]> = [];
const testWindow = {
  __TAURI__: {
    invoke: async (command: string, payload?: unknown) => {
      calls.push([command, payload]);
      return null;
    },
  },
} as unknown as Window & typeof globalThis;

async function recorded(run: () => Promise<void>) {
  const previous = globalThis.window;
  globalThis.window = testWindow;
  calls.length = 0;
  try {
    await run();
  } finally {
    globalThis.window = previous;
  }
  return [...calls];
}

test("a local library uses its own catalog", async () => {
  assert.deepEqual(await recorded(async () => {
    const target = { clientReadOnly: false, clientHostBaseUrl: "http://old-host", clientLibraryId: "old" };
    await listCatalogBrands(target);
    await previewCatalogBrand(target, "spectrum");
    await addCatalogBrand(target, "spectrum", "7");
  }), [
    ["list_catalog_brands", undefined],
    ["preview_catalog_brand", { slug: "spectrum" }],
    ["add_catalog_brand", { slug: "spectrum", version: "7" }],
  ]);
});

test("a Client names the exact Host, library and generation", async () => {
  const target = { base_url: "http://host-a", expected_library_id: "library-a", expected_target_generation: 0 };
  assert.deepEqual(await recorded(async () => {
    const client = {
      clientReadOnly: true,
      clientHostBaseUrl: " http://host-a ",
      clientLibraryId: " library-a ",
      clientTargetGeneration: 0,
    };
    await listCatalogBrands(client);
    await previewCatalogBrand(client, "spectrum");
    await addCatalogBrand(client, "spectrum", "7");
  }), [
    ["list_library_sync_host_catalog_brands", { target }],
    ["preview_library_sync_host_catalog_brand", { slug: "spectrum", target }],
    ["add_library_sync_host_catalog_brand", { slug: "spectrum", version: "7", target }],
  ]);
});

test("a Client without a complete Host target never falls back to its local copy", async () => {
  assert.deepEqual(await recorded(async () => {
    for (const target of [
      { clientLibraryId: "library-a", clientTargetGeneration: 1 },
      { clientHostBaseUrl: "http://host-a", clientTargetGeneration: 1 },
      { clientHostBaseUrl: "http://host-a", clientLibraryId: "library-a" },
      { clientHostBaseUrl: "http://host-a", clientLibraryId: "library-a", clientTargetGeneration: -1 },
    ]) {
      await assert.rejects(
        addCatalogBrand({ clientReadOnly: true, ...target }, "spectrum", "7"),
        error => appErrorCode(error) === "common.forbidden",
      );
    }
  }), []);
});

test("each brand error has its own explanation", () => {
  const t = (key: string) => key;
  const text = (code: string) => catalogBrandErrorText(createAppError(code), t);
  assert.deepEqual(
    ["unavailable", "changed", "catalog_full", "host_unsupported", "unconfirmed"]
      .map(code => text(`catalog.brands.${code}`)),
    [
      "settings.catalogBrandsUnavailable",
      "settings.catalogBrandsChanged",
      "settings.catalogBrandsFull",
      "settings.catalogBrandsHostUnsupported",
      "settings.catalogBrandsUnconfirmed",
    ],
  );
  assert.equal(catalogBrandErrorText(new Error("raw transport text"), t), "errors.requestFailed");
});
