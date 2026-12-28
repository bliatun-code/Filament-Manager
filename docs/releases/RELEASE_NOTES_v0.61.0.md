# Filament Manager v0.61.0

## Let a device look without changing anything

Open **Settings → Library & web app** on the host and turn on **Read-only access** for a device under **Paired clients**. It applies at once, also to open sessions and paired desktop clients. The device can still see and export the whole library. If it loses its pairing, for example because browser data is cleared, it counts as a new device with full access when you pair it again.

## Add other filament brands

**Settings → Filament catalog → Add a brand** lists brands from [Open Filament Database](https://openfilamentdatabase.org). Choose one to see which colors your catalog is missing, then add them together. When you add a roll, pick **Other brands** as the vendor source.

The bundled catalog no longer contains eSUN multi-packs, accessories and rows with the wrong material. Unused copies disappear from your library. Rows used by a roll or a purchase stay.

Earlier versions saved colors from **Auto-fill visible missing swatches** as your own edits, so catalog updates skipped them. If you have any, **Swatch quality** lets you choose which ones the catalog may correct.

## Find the right roll

- **Sort by** orders Inventory by name, last change, remaining weight or location.
- Loaned rolls show who has them. In Companion, you can list rolls that are low, loaned out or loaded in a printer.
- The app warns you when a roll has no saved empty spool weight, because the spool itself would count as filament.
- Printer cards show the current print, its progress and the remaining time first.

## Fixes

- Companion shows times in your local time zone and no longer goes blank after several quick reloads.
- The app starts again if it was closed in the middle of a save. The interrupted save is undone and everything saved before it is kept.
- If a page fails to load, you can reload it or continue to another page.
- A returned loan goes back to its home location, and a usage of 0 g is no longer saved as 1 g.

## Before you upgrade

This release updates the library database, and v0.60.0 and earlier cannot open it afterward. Export and validate a full backup in **Settings → Program maintenance**. For a shared library, update the host first, then each desktop client.

Saved 3MF files move out of the database to a folder beside it, so the first start can take longer than usual. Full backups still include them. If you copy the database file yourself, copy the folder ending in `-projects` too.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.61.0/Filament-Manager_0.61.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.61.0/Filament-Manager_0.61.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.61.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.60.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.60.0...v0.61.0)
