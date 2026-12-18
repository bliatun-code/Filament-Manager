# Filament Manager v0.52.0

## Share Bambu Studio profiles with your host

- **Tell similar rolls apart.** If your Mac runs Bambu Studio and your Windows PC hosts the library, open **Settings → Library & web app → Bambu Studio filament profiles** on the paired client. Review the list and select **Share profiles**. The host can distinguish two white PETG products by profile ID even when the Mac is off.
- **Choose what stays on the host.** Only the profile ID, name, vendor and material are shared. Refresh and update the copy after editing profiles in Studio. **Stop sharing** removes your contribution from the host.
- **Recognize a single clear match.** When an idle printer reports an unknown custom profile without RFID, a fresh, complete AMS reading can fill an empty slot if only one available roll fits the material and colour. Conflicting profiles and competing slots still require a manual choice.
- **Correct an estimate.** Look for **Auto-selected** in Printers and Companion. If the actual roll is missing from inventory, clear the slot and register the roll. Repeated readings respect your correction.
- **Open libraries with renamed catalog entries.** Fixed a startup failure after editing a built-in filament. Your edits, spool links, remaining weights and wishlist links are preserved.

## Before you upgrade

Export and validate a full backup in **Settings → Program maintenance**. Update the host first, then each desktop client. Both need 0.52.0 or later for profile sharing.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.52.0/Filament-Manager_0.52.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.52.0/Filament-Manager_0.52.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.52.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.51.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.51.0...v0.52.0)
