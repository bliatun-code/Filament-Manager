# Filament Manager v0.51.0

## Find the right spool, plate and print

- **See your AMS as it sits on the printer.** The Bambu Lab P3C with AMS 3P shows seven positions in two rows. The H3C with AMS 3H shows nine. In **Printers** and Companion, select a position to jump to its controls. Empty slots keep their place.
- **Watch a print from your desktop.** Open **Dashboard → Camera → Live** for local RTSPS video on supported X1, P2S, P3C, X2D, H2 and H3 printers. Enable **LAN Only Liveview** on the printer and **Model and camera** on the Host. Cloud access can stay on. P1 and A1 printers keep their existing camera view.
- **Rename a printer and keep its history.** Projects use the printer ID to group earlier and later prints under the new name. Older entries keep their saved name if the library cannot identify the original printer.
- **Choose your printer order.** Under **Settings → 3D printers → Printer order**, use the arrows to put your most-used printers first. Dashboard and Printers share the order you choose for this library on this device.
- **Match named plates from Bambu Studio.** Live tracking uses attached G-code estimates to distinguish projects with the same filename. If the sliced weight differs, for example after adding copies, **Filament estimates differ** lets you compare both estimates before you link or ignore the job. Restoring a project can also recover suggestions from the past 24 hours, even when an older print has the same name.
- **Know which build you have.** Update checks can offer the official build when a test build has the same version number. Under **Help**, open the current product gallery or choose between the guide for your release and the latest guide.

## Before you upgrade

Export and validate a full backup in **Settings → Program maintenance**. For a shared library, update the Host first and then each desktop Client. Both need 0.51.0 for the new camera features. On some printers, plate previews and weight estimates also require external storage and **Print Options → Store Sent Files on External Storage**.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.51.0/Filament-Manager_0.51.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.51.0/Filament-Manager_0.51.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.51.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.50.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.50.0...v0.51.0)
