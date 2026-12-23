# Filament Manager v0.55.0

## Manage host backups from your desktop client

Open **Settings → Library & web app → Library status → Manage backups**. Once the host approves your paired desktop client, you can choose a folder from the host’s list, turn automatic backups on or off, back up now, and validate or download a saved copy. The host runs the schedule even when the client is closed.

Only the host can add folders or grant and revoke client access. Backups contain the full library and are unencrypted. Keep the folders and downloads private.

With automatic backups enabled, the **Dashboard** warns you if a backup fails or 48 hours pass without a successful copy. Select **Library status** to check the last backup.

## Plan prints with the right TPU

Projects now recognise `TPU-AMS` in a print file as **TPU for AMS**. A matching roll can now cover the plate’s needs without a false **Waiting for filament** warning. Standard TPU, TPU for AMS and 2.85 mm TPU count separately, even when the colours match.

On the **P1S**, use **EXT** for standard TPU. TPU for AMS can use the AMS. On the **P3C** and **H3C**, select the integrated AMS slot holding the roll, including when using the bypass. For rolls without RFID, check the assigned roll and the material and colour reported by the printer.

## Before you upgrade

Export and validate a full backup in **Settings → Program maintenance**. Update the host first, then each desktop client. Both need the update for remote backup management.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.55.0/Filament-Manager_0.55.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.55.0/Filament-Manager_0.55.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.55.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.54.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.54.0...v0.55.0)
