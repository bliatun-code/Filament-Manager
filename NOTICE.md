# Filament Manager Notices

Filament Manager is licensed under the GNU Affero General Public License v3.0
or later. See [LICENSE](LICENSE) for the full license text.

Bambu Lab, eSUN, and other vendor or product names are trademarks of their
respective owners. Filament Manager is an independent project and is not
affiliated with, sponsored by, or endorsed by those vendors.

## Printer images

Official printer thumbnails from Bambu Studio (Bambu Lab) and PrusaSlicer
(Prusa Research) are redistributed under AGPL-3.0. The original files are
included unmodified. Per-file source URLs and SHA-256 hashes are recorded in
`ui/src/assets/printers/sources.json`; upstream license texts are beside them.
Separate AI-processed transparent illustrations based on eight of those
thumbnails are used for display. Their sources, processing prompts and output
hashes are recorded in `ui/src/assets/printers/companion-derivatives.json`.
The original licensed files remain included alongside the derivatives.
Some closely related printer revisions share a family image. Models without
suitable licensed artwork use the application's neutral illustration.
These images identify supported equipment and do not imply endorsement.

## Filament data from Open Filament Database

When you add a brand to the catalog, the app downloads its colors from
[Open Filament Database](https://openfilamentdatabase.org). The data is
Copyright © 2025 SimplyPrint ApS and the Open Filament Database contributors
and is available under the
[MIT license](https://github.com/OpenFilamentCollective/open-filament-database/blob/main/LICENSE).
No copy of the database is included with the app.

## Filament data from TigerTag

When eSUN's own catalog cannot be reached, the app can add missing eSUN colors
from the [TigerTag public registry](https://github.com/TigerTag-Project/TigerTag-RFID-Guide),
which is maintained by TigerSystem. The registry data is dedicated to the public
domain under
[CC0 1.0](https://github.com/TigerTag-Project/TigerTag-RFID-Guide/blob/main/LICENSING.md).
No copy of the registry is included with the app. TigerTag is a trademark of
TigerSystem, which is not affiliated with Filament Manager and does not endorse it.

## Interface icons

Lucide icons are used under the ISC license, with notices for icons derived
from Feather. See `ui/src/assets/licenses/lucide-LICENSE.txt` for the full notice.

## Windows installer template

The Windows NSIS installer uses an adapted Tauri CLI 2.12.4 template under
the MIT license. The source version and checksum are recorded in the template
header. See [the upstream license notice](src-tauri/windows/TAURI-MIT.txt).
