import assert from "node:assert/strict";
import test from "node:test";
import { buildInventoryPalettes } from "./inventory_palettes";
import type { MasterRow, SpoolWithMasterRow } from "./tauri_inventory_client";

function roll(master: Partial<MasterRow> = {}, status = "IN_STOCK", id = "roll"): SpoolWithMasterRow {
  return {
    spool: { id, master_id: master.id ?? "master", status },
    master: {
      id: "master", vendor: "eSUN", material: "PLA", filament_name: "PLA-Silk Magic",
      color_name: "Gold Silver", hex_color: "multi(#DAA66A,#D4D0C7)", default_weight: 1000,
      ...master,
    },
  };
}

test("Gold Silver can be selected by either stored component with a single eSUN brand palette", () => {
  const rows = [
    roll(), roll({ vendor: "ESUN" }, "ASSIGNED", "second-roll"),
    roll({ vendor: " eSun ", id: "manual-copy" }, "IN_USE", "legacy-loaded-roll"),
  ];
  assert.deepEqual(buildInventoryPalettes(rows), [{
    brand: "eSUN",
    colors: [
      { name: "PLA-Silk Magic · Gold Silver (#D4D0C7)", hex: "#D4D0C7" },
      { name: "PLA-Silk Magic · Gold Silver (#DAA66A)", hex: "#DAA66A" },
    ],
  }]);
  assert.deepEqual(buildInventoryPalettes([roll({ hex_color: "#c0c0c0" })]), [{
    brand: "eSUN", colors: [{ name: "PLA-Silk Magic · Gold Silver", hex: "#C0C0C0" }],
  }]);
});

test("only on-hand rolls with a usable name and stored swatch appear, including assigned rolls", () => {
  const inactive = ["BORROWED", "LOANED_OUT", "EMPTY", "LOST", "MISSING", "DELETED", "UNKNOWN"];
  const rows = [
    ...inactive.map((status) => roll({ color_name: status, hex_color: "#123456" }, status)),
    ...[null, "", "not a color", "multi(#123,invalid)"].map((hex_color) => roll({ hex_color })),
    roll({ material: "", filament_name: "", color_name: "" }),
    roll({ vendor: "Bambu", filament_name: "PLA", color_name: "Black", hex_color: "000" }, "ASSIGNED"),
    roll({ vendor: "Bambu Lab", filament_name: "PLA Matte", color_name: "Dark", hex_color: "#000000" }),
    roll({ vendor: "", color_name: "Ocean", filament_name: "PETG", material: "PETG", hex_color: "gradient(#03f,#0033ff)" }),
  ];
  assert.deepEqual(buildInventoryPalettes(rows), [
    { brand: "Bambu Lab", colors: [
      { name: "PLA · Black", hex: "#000000" },
      { name: "PLA Matte · Dark", hex: "#000000" },
    ] },
    { brand: "Generic", colors: [{ name: "PETG · Ocean", hex: "#0033FF" }] },
  ]);
  assert.deepEqual(buildInventoryPalettes([]), []);
});

test("equal titles with different colors remain accessible even when a stored name already uses the suffix", () => {
  const rows = [
    roll({ hex_color: "#123" }),
    roll({ hex_color: "#456" }),
    roll({ color_name: "Gold Silver (#112233)", hex_color: "#789" }),
  ];
  assert.deepEqual(buildInventoryPalettes(rows), buildInventoryPalettes([...rows].reverse()));
  assert.deepEqual(buildInventoryPalettes(rows)[0].colors, [
    { name: "PLA-Silk Magic · Gold Silver (#112233) (2)", hex: "#112233" },
    { name: "PLA-Silk Magic · Gold Silver (#445566)", hex: "#445566" },
    { name: "PLA-Silk Magic · Gold Silver (#112233)", hex: "#778899" },
  ]);
});
