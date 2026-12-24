# Filament Manager v0.56.0

## Fill in missing print usage without deducting filament twice

On the desktop, open **Printers → Record missing usage**. Choose a recent successful Bambu Live print and select the original sliced `.gcode.3mf` file. Check the plate, layers and estimated grams before saving. Filament Manager adds the estimate to the existing print and leaves each roll’s remaining weight unchanged.

If you registered the same roll twice in one slot, the app can use the surviving entry when the printer log confirms the same RFID for both registrations. Prints with incomplete or conflicting roll information stay off the list.

## Link support rolls and check sample weights

When an AMS reads a new RFID, the roll picker opens on **Inventory**. For `PLA-S`, check the suggested **Support for PLA** rolls, including **Support for PLA (New Version)**. Use **Bambu catalog** to create a new roll.

AMS 3P and 3H can report grams directly. A 250 g sample with 247 g left now shows **98.8%** even if the printer reports 24%. If the AMS sends only a percentage for a sample roll, the app leaves the weight estimate blank.

During a print, Filament Manager can track a drop in weight on an identified roll even if the first reading is slightly above its inventory balance. When the print finishes, the app accounts for any grams already deducted from that roll.

## Follow a Bambu Live print

- On the P3C and H3C, see which PrintTool is mounted and which tools are docked. Empty positions without tools no longer count as loaded rolls. The app also shows relative humidity when available.
- Live video starts more reliably on printers that send frames during camera setup. If playback fails, the message helps identify where the connection stopped.
- Model previews and project matching can use verified details from the current print when the printer sends an internal filename or leaves the plate out of a later update.

## Before you upgrade

Export and validate a full backup in **Settings → Program maintenance**. If you share a library, update the host first, then each desktop client.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.56.0/Filament-Manager_0.56.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.56.0/Filament-Manager_0.56.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.56.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.55.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.55.0...v0.56.0)
