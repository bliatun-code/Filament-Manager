# Filament Manager v0.50.0

## Projects and your shared library

- **Plan a print across multiple plates.** Import a saved 3MF from Bambu Studio to see the plates, parts and colors. Add the matching `.gcode.3mf` to estimate filament use by color for each plate. Check what is loaded in the AMS and which plates can wait.
- **Keep track of every copy.** Link printer jobs to plates, review the result and start a new run when you need more. If you printed a part in the wrong color, mark it as a misprint. Recorded time and filament still count toward costs. The part stays on your list.
- **Find a print again.** Turn on automatic print history to collect recent unplanned prints under **Completed**. By default, the app saves a copy of each 3MF model you import. You can change this in **Project settings** and download a saved model later.
- **Plan your next refill.** Explore colors from your inventory in AMS Studio. Compare reporting periods and see which filaments could run short in the next 30 days based on your recorded use.
- **Make a project album.** Add photos from your phone, crop a cover, mark favorites and browse the calendar. In **Statistics → My print year**, choose up to five projects for a personal A4 poster.
- **Share and protect your library.** The Host keeps projects, photos and saved models together. Check library and build details on your desktops. Full backups now include projects and Trash. You can also restore a single missing project from a matching backup or turn on automatic backups.

## Before you upgrade

Before updating, export and validate a full backup in **Settings → Program maintenance**. A paired Client can download the backup from its Host. Keep that copy. If you share a library, update the Host first, then each desktop Client. Check the library ID and counts, then make a new full backup in format v2.

The library upgrade changes the database format. The published 0.40.0 app cannot open the upgraded library. If you need to restore a v1 backup, use a new, empty library before enabling automatic print history. Store backups in a private location. They are unencrypted and exclude credentials, device pairings and external files.

[Download for macOS](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.50.0/Filament-Manager_0.50.0_universal.dmg) · [Download for Windows x64](https://github.com/bliatun-code/Filament-Manager/releases/download/v0.50.0/Filament-Manager_0.50.0_x64-setup.exe)

[Windows installation guide](https://github.com/bliatun-code/Filament-Manager/blob/v0.50.0/docs/development/WINDOWS_DISTRIBUTION.md) · [All changes since v0.40.0](https://github.com/bliatun-code/Filament-Manager/compare/v0.40.0...v0.50.0)
