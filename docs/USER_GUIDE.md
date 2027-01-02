# Filament Manager — User Guide

[Download the latest release](https://github.com/bliatun-code/Filament-Manager/releases/latest) · [Norsk veiledning](BRUKERVEILEDNING.md)

Keep track of your filament, remaining weight, loans and loaded printer slots.

[Check a project before printing](#check-filament-before-printing) · [Compare usage and stock](#why-job-usage-and-stock-can-differ) · [Reprint on another printer](#make-more-copies-of-a-model) · [Manage backups](#automatic-backups)

## Get started

1. Install the macOS DMG or Windows setup EXE from the latest release.
2. Add the filament you own under **Inventory → Add filament**.
3. Add your printers and assign spools to their slots.
4. Choose your language and theme under **Settings → General**.

### From filament swatches to a palette

Would you use bright white or warm white next to a deep green? Lay out your Bambu Lab swatches or samples you printed yourself. Open **Inventory → More → Color map** to see which combinations you can make with the spools you have.

Turn on **Print texture** next to the spool count to simulate the top layer of a print. The colour map recognises matte, silk and metallic finishes from the material type and filament name. Other filaments use the standard texture. The small swatch beside the hex code shows the original flat colour. The app remembers your choice on this device for the current library.

A layers icon marks colours available in more than one finish. Select the swatch to compare them side by side. Try searching for `Silk` to narrow the list to matching spools. Check a physical sample if the sheen matters.

| Colours and grams on hand | Four palettes for the same design |
| --- | --- |
| [![Colour tiles showing remaining grams across 44 spools](images/v0.60.0/color-map.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/color-map.png) | [![Orbit previews in Nature, Retro, Pastel and Neon using PLA from inventory](images/v0.60.0/palette-ideas.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/palette-ideas.png) |

1. Filter by material, for example **PLA**. Spools with the same colour code share a tile. If each matching spool has a known weight, the tile shows the total grams left. Select a solid colour to see the individual spools and similar shades.
2. Open **Palette**. The first colour sets the background. Add up to three more, then try **Mountains**, **Lighthouse** or **Orbit**. Choose **Rotate colors** to swap the colours around.
3. Choose **Inspire me** to compare suggestions such as **Nature** and **Retro** on the same design. You need at least two different solid colours in stock that match your filters. Select a suggestion to try it. **New ideas** appears when more combinations are available.
4. Compare the physical swatches in the light where the print will go. Matte and glossy whites can look identical on screen. Name your palette and choose **Save**. Find it again under **My palettes** on this device in the same library.

> **Label your printed swatches with the spool reference from Filament Manager.** For a spool shown as `#123456`, search for `123456` in **Color map**. Clear the search to bring the other colours back.

Choose **My model** beside the three designs to [try the palette on your own 3MF](#color-studio).

In **AMS Studio**, enter the grams needed per colour, name the plan and choose **Save project**. **AMS plans** (labelled **Projects** in the screenshot above) counts only saved slot plans. The printer and its loaded spools stay unchanged.

## One library, several ways to use it

**Standalone** keeps the library on this computer. **Host** shares its library
with other devices. **Client** connects another desktop to that Host.
Choose the role under **Settings → Library & web app**; keep the Host running
while other devices use its library.

### Check the library and build numbers

Open **Settings → Library & web app → Library status**. On a Client you can compare the app version and build number of both devices. Two builds may share a version number. Select **Refresh** to verify the Host again. A version from a saved snapshot is labelled accordingly. Update the Host first if it is too old to report library status.

Look for **Test build**, **Official build** or **Local build** beside each device. Older devices may show **Build type unknown**. Two matching test builds can both need the official release.

Select **Check for updates** under **Settings → General → Updates**. If you see **Official build available**, you can install it even though the version number is unchanged. On a Client, **App versions** under **Library & web app** shows which device needs it. Download and install on each device separately, starting with the Host.

Check the device names and the last eight characters of the library ID before making major changes. The overview counts projects outside Trash, project photos, saved 3MF copies, archived plates and printers. It also shows automatic backup status. On the Host you can see the last reported build of each paired desktop Client that has identified itself since startup.

If an automatic backup fails or 48 hours pass without a successful copy while the schedule is enabled, the Dashboard shows a warning. Select **Library status** to check the last copy and [manage backups](#automatic-backups). A healthy or disabled schedule stays quiet.

## Overview

Check available rolls, loaded printers and low-stock reminders. Purchase suggestions stay collapsed until you need them.

### On this day

When you have accepted prints from the same date in earlier years, the **Dashboard** shows a memory card. Use the arrows to browse projects and years. Select **Project album** to open the project in the corresponding month.

The card uses projects in the current library, including archived runs. Counts, filament use and print time cover accepted prints on that day. Printer jobs use the local date they finished and manual prints use the date you recorded them. The project photo may have been taken later.

### Control room

Choose a printer in the Dashboard sidebar to see its assigned rolls and print history. The Dashboard shows one printer at a time and remembers your choice for this library when you reopen the app. A printer connected to Bambu Live also shows job progress and temperatures.

If you have several printers, open **Settings → 3D printers → Printer order** and use the arrows to move them. **Dashboard** and **Printers** share this order. Changes are saved automatically for this library on this device. Choose **Default order** to show printers in the order you added them.

[![Model preview and print progress on Borealis, with the filament consumption chart below](images/v0.60.0/overview.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/overview.png)

Model images and camera access are off by default for each printer. You can change it on the Host or a standalone computer. On a paired desktop Client, the checkbox is read-only.

1. Open **Settings → 3D printers** and choose **Reconfigure** next to the printer.
2. Under **Live Bambu status**, check **Enable live status**.
3. Select **Model and camera**, then **Save changes**. If the option reads **Model image**, this printer supports the plate preview only.
4. For printers with local video, enable **LAN Only Liveview** on the printer’s touchscreen. Cloud access can stay on. You can leave the printer’s general LAN Only mode off.

**Model** shows a preview of the active plate from the print file. When the printer is idle, the app can show the saved preview of the last successful plate. If the printer still reports 100% but has cleared the file details, the job name must match and the remaining details must agree. **Print history** shows when the last job finished.

On the **Dashboard**, click the model preview or select **Camera**. Use the expand button to see a larger picture.

| Printer | What to expect in **Camera** |
| --- | --- |
| X1, X1 Carbon, X1E, P2S, P3C, X2D, H2D, H2D Pro, H2S, H2C and H3C | **Live** plays local H.264 video over RTSPS when **LAN Only Liveview** is on. Older systems may show a series of stills. |
| P1P, P1S, A1 and A1 mini | The first view is a timestamped still. Choose **Live** for consecutive images. |

Choose **Manual** and click **Refresh** for a single picture, or select 10, 30 or 60 seconds between pictures. Automatic refresh pauses when you leave the camera view or hide the window. Filament Manager does not record camera footage.

[![Camera view of a white print on the build plate](images/v0.60.0/overview-camera.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/overview-camera.png)

For RTSPS video on a paired desktop, update both the Host and Client to 0.51.0 or later.

A paired desktop Client receives pictures and video from its Host. The printer access code stays on the Host. In the same Client window, the Dashboard resumes your chosen view and refresh interval when the Host reconnects.

When the Host is busy, live video can slow down briefly to give library updates priority. The time below the picture shows when it was captured. The Client automatically resumes normal speed as the Host catches up. You can leave the camera open.

If the Host asks the Client to wait, the Dashboard can keep the last verified connection green for up to 15 seconds. A longer delay shows that live data is unavailable. Pairing problems appear immediately. For repeated delays, [check both builds](#check-the-library-and-build-numbers). The video and connection improvements require version 0.59.0 or later on both desktops.

**Network privacy.** RTSPS encrypts video between the printer and the Host. The Client uses its existing library connection. With an HTTP Host address, images travel unencrypted between the Host and Client. Use a [trusted private network](../SECURITY.md#trusted-lan-companion-safeguards).

#### Live temperatures but no images?

- **The image panel is missing.** Check that **Model image** or **Model and camera** is enabled for the selected printer. If you use a Client, check its connection to the Host and verify the setting on the Host.
- **No model preview.** On newer printers, some firmware versions require external storage to share the print file. Insert a compatible SD card or USB drive and enable **Print Options → Store Sent Files on External Storage** if available. This may also affect access to the estimated filament weight and bed type.
- **No camera image.** For local video, check **LAN Only Liveview** and confirm that the Host can reach the printer on the local network. Select **Camera → Refresh**. If login fails, check the printer access code on the Host. If asked to check the printer identity, verify the printer before trusting it.
- **The app cannot read the camera stream.** `RTSP PLAY` indicates a problem starting the stream on the Host. `RTP` indicates a problem reading the video packets. Try **Camera → Refresh**. If the problem persists, report the text in parentheses, the printer model and the app versions on the Host and Client. Keep the access code private.
- **The app asks you to check H.264 support.** Check playback on the device where you opened the camera. If the Host can play the video, check the Client and its connection to the Host.

#### Do you also use Home Assistant?

[ha-bambulab](https://github.com/greghesp/ha-bambulab/blob/main/docs/setup.mdx#printer-requirements) uses the same **LAN Only Liveview** setting. Bambu Handy and Bambu Studio can still use cloud access. External storage applies to the print file. Filament Manager can display the camera directly without Home Assistant or a separate video player.

## Inventory

[![Spool cards with colours, locations and remaining weights](images/v0.60.0/inventory.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/inventory.png)

Search or filter by material and colour, then open a spool for its location and remaining weight. **Sort by** orders the stock by name, last change, remaining weight or location, and the app remembers the choice on this computer. Loans, storage locations and orders have their own Inventory tabs. Use **More → Color map** to [compare filament swatches and save a palette](#from-filament-swatches-to-a-palette).

In the desktop app and Companion, you can enter search terms in any order. For example, `blue PETG shelf` finds a Deep Blue PETG roll on Shelf 2. To distinguish similar rolls, add the roll reference, such as `#100003`. This also works when choosing a roll for a printer or a loan. In loan history, you can combine the reference with the borrower's name. Inventory search also finds the batch code and supplier reference saved with a roll. Purchases, statistics and **Color map** also accept the words in any order. Projects looks for the text as you typed it first. If it finds nothing, the words can be in any order there too.

Select the roll count beside a location to see which rolls are there or have it as their home location. Search includes all rolls linked to that location, including those on later pages.

### Add another brand to the catalogue

1. Open **Settings → Filament catalogue → Add a brand** and choose a brand. The app shows the colours your catalogue is missing.
2. Select **Add … colors** to add all of them. Filaments already in the catalogue keep their names, colours and weights.
3. When you add a roll, choose **Other brands** as the vendor source to find them.

The colours come from [Open Filament Database](https://openfilamentdatabase.org), which volunteers maintain. Some brands have no colours there yet; enter those rolls under **Generic**. The app only fetches 1.75 mm filament, and the catalogue holds up to 5,000 filaments. Bambu and eSUN are updated under **Vendor catalog updates** instead. In Companion, enter rolls from other brands manually.

On a Client, the brand is added to the Host’s catalogue. If the connection drops before the Host answers, choose the brand again to see whether anything is still missing.

### Let the catalogue correct suggested colours again

Version 0.60.0 and earlier saved colours from **Auto-fill visible missing swatches** as your own edits, so catalogue updates skipped those filaments. If your catalogue has any, a notice appears under **Settings → Filament catalogue → Swatch quality**.

1. Select **Review colors**. Each filament shows what will change, such as a new colour or weight.
2. Tick the filaments the catalogue may update. Leave out any where you changed the name, weight or product page yourself, because catalogue updates replace the weight and product page too.
3. Select **Allow updates for … filaments**. Colours that come with the app are filled in straight away. The others can change the next time you update the vendor’s catalogue.

### Use inventory colours in Bambu Studio on Mac

1. In Inventory, select **More → Export color palette to Bambu Studio**. Each brand gets its own `.clr` file in a new **Downloads** folder. The export includes all on-hand rolls, including loaded rolls, regardless of search or filters. Identical rolls share a colour entry.
2. Open the AMS slot in Bambu Studio, choose the material profile and click **+** in the colour picker. Select **Color Palettes → … → Open…** and open the brand's file, such as `Filament Manager - eSUN.clr`.
3. Select the filament by name and confirm. For a two-colour roll such as **PLA-Silk Magic · Gold Silver**, either stored colour is available. Live MQTT uses the colour and material profile to match the roll to inventory.

You can also export on Windows and transfer the files to a Mac. The named palette import is part of the [macOS colour picker](https://developer.apple.com/library/archive/documentation/Cocoa/Conceptual/DrawColor/Concepts/AboutColorLists.html).

## Printers

[![Aurora with its AMS 3P rack and Borealis printing with white PLA from AMS slot 3](images/v0.60.0/printers.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/printers.png)

### Find a roll on the P3C or H3C

Look at the AMS from the front. **Printers** and Companion show the same two rows. Select a numbered position to jump to its controls. Empty positions stay in place, and the external holder (EXT) is listed separately.

| Printer | Back row | Front row |
| --- | --- | --- |
| P3C with AMS 3P | 2 · 4 · 6 | 1 · 3 · 5 · 7 |
| H3C with AMS 3H | 2 · 4 · 6 · 8 | 1 · 3 · 5 · 7 · 9 |

With Bambu Live, you can see whether each **PrintTool** is docked or mounted on the print head. Open a slot to see nozzle diameter and wear when available. The app shows the wear value as reported by the printer.

**No PrintTool** describes the tool. A roll with a filament profile can still appear without RFID. If you have five rolls and two empty positions without tools, the rack shows **5 / 7**. Missing tool data alone never clears an assigned roll.

When the AMS reports relative humidity, the app shows it as a percentage alongside the temperature. Units that report only a humidity level still show the level.

### Load or identify a roll

Open the slot under **Printers**. Choose **Select roll** for an empty slot, **Replace roll** to change its assignment, or **Empty slot** in the picker to return the roll to inventory. All three actions preserve the recorded weights. For an untagged roll you explicitly chose, the app remembers your choice for the current AMS palette. After you manually clear the slot, it waits for evidence of a physical change before assigning an untagged roll again.

A fresh reading of a registered RFID identifies the roll automatically. If the AMS reads a new, unregistered RFID, the old assignment is released. Choose **Link observed roll** to register the tag.

- **Already in inventory.** Under **Inventory**, search the suggested rolls and check the spool reference, colour and remaining grams. Choose **Save RFID** to link the tag to the existing roll and assign it to the slot.
- **New roll.** Open **Bambu catalog** and search by material, colour or filament code. Check the starting weight before confirming, especially for a sample roll. Confirming creates one roll and assigns it with the observed RFID. A fresh AMS estimate sets its remaining grams.

If the AMS reports **PLA-S**, the suggestions can include both **Support for PLA** and **Support for PLA (New Version)**. The product name alone does not tell you whether you already own the roll. Check **Inventory** first.

### Identify an untagged roll

Even without RFID, the AMS can report the filament ID of the preset selected for a slot. Filament Manager recognizes 103 Bambu Studio system materials, including on a host without Studio installed. Each material uses the same ID across the printers and nozzle sizes that support it. The host can also look up custom profiles saved locally or shared by a paired client. Studio can be closed.

For example, `GFL03` identifies eSUN PLA+. If Beige is the only available roll in that product line within range of the selected palette color, the app can assign Beige automatically.

#### Share custom profiles with the host

Update both the host and the paired desktop client to 0.52.0 or later before sharing profiles.

If Bambu Studio is on your Mac and your library is on a Windows PC, you can share the Mac’s filament profiles. This lets the host tell white eSUN PETG+HS from white PETG Basic even when their colours look alike.

1. On the paired client, open **Settings → Library & web app → Bambu Studio filament profiles**. Check the host name and the list. Identical profiles for different nozzle sizes appear once.
2. Choose **Share profiles**. The host gets a copy of the profile ID, name, vendor and material shown in the list. Temperatures, print settings and account files stay on the client. The host can use its copy while the client is off. Open the same panel on the host to see the profiles it received.
3. After editing profiles in Studio, choose **Refresh** to read the list again, then **Update profiles** to replace the host’s copy. **Stop sharing** removes this client’s copy from the host. Your originals stay in Studio.

If the same ID refers to different products, the panel lists that ID and the app suspends its use. Revoking a pairing removes that client’s contribution. Share the profiles again after restoring the library on a new host.

#### When only one roll fits

If the printer is idle and reports an unknown custom preset without RFID, the app can fill an empty slot when only one available roll matches the material and colour. This requires a fresh, complete report. Nearby colours can qualify even when their HEX values differ. A known product line still narrows the choice. This fallback excludes Bambu rolls, tagged rolls, loans, depleted rolls and rolls already assigned elsewhere.

**Auto-selected** beside a roll reference marks an estimate. If the actual roll is missing from inventory, choose **Printers → Replace roll → Empty slot**. Add the roll and select it for the slot. The app preserves recorded weights and respects your choice when the AMS repeats the same report. These changes affect only the library.

#### Generic presets and roll selection

With a built-in Generic preset and a fresh AMS report without RFID, Filament Manager compares the reported material, variant and colour with available non-Bambu rolls in inventory. For the presets below, a roll must have a single inventory swatch within 13 colour-distance points of the AMS colour. The app can fill an empty slot when only one roll matches. See the [full list of 30 built-in Generic filament IDs](development/ARCHITECTURE.md#built-in-generic-filament-ids).

If several rolls match, the app can choose a partly used roll when all candidates are the same product and colour and inventory shows that every other roll is full and unused. For example, if one of two identical 1,000 g rolls has 200 g left and the other is unused at 1,000 g, the app selects the 200 g roll. If different products match, several rolls are partly used, or the records leave their use uncertain, choose the physical roll by its reference in the slot picker.

| Bambu Studio preset | Example |
| --- | --- |
| Generic PLA (`GFL99`) | eSUN PLA-Marble Grey can be selected automatically. If Metal Silver also matches the reported grey, both rolls are offered. |
| Generic PETG (`GFG99`) | A blue eSUN PETG+HS roll is eligible alongside ordinary PETG in the selected colour. |
| Generic TPU (`GFU99`) | A black TPU 95A roll can match. For the same colour in **Generic TPU for AMS** (`GFU98`) or **Generic TPU (2.85 mm)** (`GFU97`), the app looks for the corresponding variant. |
| Generic PETG HF (`GFG96`) | A red eSUN PETG+HS roll matches this preset. Eligible PETG grades include HF, High Flow, PETG+HS and High Speed. A PETG-CF roll of the same colour belongs to the Generic PETG-CF (`GFG98`) preset. |
| Generic ABS (`GFB99`) | For Print With Smile ABS Matte Black stored as `#232323`, an AMS report of `#000000` is outside the colour limit. A report of `#1A1A1A` falls within it. Check the colour received in Live diagnostics if a roll is missing from the suggestions. |
| Generic PLA High Speed (`GFL95`) | Three partly used black eSUN PLA+HS rolls with the same swatch produce three candidates. The slot waits for your choice even if one roll has fewer grams left than the others. |

**Generic PLA Silk** (`GFL96`) also compares each component colour of a Silk roll across manufacturers. For eSUN PLA-Silk Magic Gold Silver, either the gold or silver swatch can identify the roll. For different Silk products, automatic selection requires a colour match within 13 points and a lead of at least four points over the next candidate. Selecting **eSUN PLA Silk** in Studio, if you have added that preset, narrows the search to eSUN.

#### When a slot assignment is out of date

While the printer is idle, a fresh AMS preset can show that a roll has been replaced. For example, if the AMS reports eSUN PLA Matte and the previous roll was eSUN PLA+, the old roll returns to stock even when the colors look similar. A clear candidate can take its place automatically. When several different colors fit and the best two candidates are less than four points apart, the slot stays unassigned. Open the roll picker to see the ranked suggestions. Use **Replace roll** to correct an automatic assignment that picked the wrong roll.

During a print, the app can replace an older assignment when the reported material or colour contradicts it and the active plate profile and feeding slot identify one candidate. When idle, it can also use a matching preset, material and palette from an earlier plate on that printer. For a named product or Silk match, a roll with recorded use can take priority over an unused roll of the same product and colour. If the physical reading conflicts with the inventory assignment, the printer card shows the observed material and any AMS estimate, with the saved assignment listed separately. Open the picker to identify the roll.

### Check which plate and roll supplied a print

During a print, Bambu Live shows the job name, printer-reported G-code filename, plate and layers when available. A filename can still say “PETG” after you switch materials in Bambu Studio. The sliced 3MF file, when available over the printer’s local FTPS connection, gives the planned grams and filament profiles for each plate. The feeding AMS slot lets you check which physical roll supplied the print.

When the file has a generic or unrecognized filament profile, a more specific profile from the feeding AMS slot can help identify the roll. If both sources give only Generic PLA and two different rolls have the same grey swatch, choose the loaded roll in the slot picker.

For a multi-plate file, the printer’s plate number takes priority. If it reports only the total layer count, the app can select the plate when exactly one plate matches. With several possible matches, the plate and its planned grams remain unknown.

Some printers report an internal name such as `plate_1.gcode`. Filament Manager looks for the archive with the exact job name and checks the plate and layer count. If later updates omit the filename or plate, the preview and project view can use verified details from the same ongoing print.

During warm-up, the printer may still show the previous roll. For example, if it switches from A2 to A3 before the first layer and then prints with the registered roll in A3, the app charges only A3 for the plate. A roll that stays in the feeder as printing starts can count even when the printer reports the first layer and the slot in separate messages.

On completion, the job records the selected plate’s full planned weight. If the file is unavailable or its plate remains ambiguous, the gram estimate stays unknown. On a confirmed stop or failure, the app uses the latest progress reported within three minutes of the stop. For example, 50% of an 11.39 g plate gives a 5.695 g estimate. A confirmed stop at 0% can give 0 g. With no usable plate or progress for an interrupted print, usage stays unknown. Reconnecting or reopening the app preserves a recorded settlement. A confirmed reprint is a separate job.

For a completed multi-filament plate, the file gives each filament’s share and the printer maps the filaments to AMS slots. The app deducts the shares it can tie to the rolls that fed the print. An unresolved share stays in the job total.

On an interrupted print, the app uses reported progress to estimate consumption. If it followed the print from startup and saw only one identified roll feed, it assigns the estimate to that roll, up to its planned share for the whole plate. For example, stopping at 55% of an 8.83 g plate gives a 4.857 g estimate. If only A2 fed and the file planned 5.34 g from A2, the app records 4.857 g against A2 and 0 g against A3.

When several colors map to the same AMS slot, FM adds their planned amounts together for that slot. If one confirmed roll fed the entire print up to the interruption, FM calculates the cost from the estimated usage and the roll’s purchase price. If the AMS already reduced the remaining weight on that roll during the job, FM leaves the balance and rounding remainder unchanged. Otherwise, the usual stock deduction applies.

When all planned slots have fed, the app divides the estimated consumption in proportion to each filament’s planned weight. For example, stopping at 10% of a 50.11 g plate gives a job estimate of 5.011 g. If both rolls start with zero rounding remainder and have no AMS weight corrections, the app records the following amounts.

| Roll | Planned for the plate | Estimated at 10% | Stock deduction | Remainder carried forward |
| --- | ---: | ---: | ---: | ---: |
| A2 | 22.48 g | 2.248 g | 2 g | +0.248 g |
| A3 | 27.63 g | 2.763 g | 3 g | −0.237 g |

The next time each roll feeds a print, the app adds its signed remainder before rounding that roll’s stock deduction. If the app connects halfway through a multi-color print and sees only one slot feed, the estimated job consumption stays unallocated.

### Register an RFID roll after printing

Bambu Live saves a roll’s RFID with the print when the printer confirms that the roll is feeding filament. If the roll is missing from inventory, register it later or link its RFID to an existing roll. When there is one clear match, the app automatically assigns that roll’s share of the recorded usage to the correct print. The project shows the material cost once all shares have a purchase price, currency and initial weight.

Linking preserves both the remaining weight and the job total. If the AMS reports 830 g left after a 2.51 g print, accepting the AMS estimate leaves 830 g on the roll. History counts the 2.51 g once.

If the print itself lacks an RFID reading, FM can still identify the roll when you register it. The printer must have fed filament from that slot. Both the tag UID and tray UUID must match in the same slot on the same printer within six hours before the start and six hours after the end. You can register the roll later. If the slot was emptied, the printer disconnected, readings conflict or multiple rolls match, FM leaves the usage unassigned.

When Bambu Live starts or you register an RFID roll, FM also checks older prints with recorded usage and no linked roll. Every recorded deduction and correction must belong to the same print, slot and RFID. The corrected total must match the print's recorded usage exactly. If just one roll matches, FM calculates the cost from its recorded purchase price. The remaining weight and the original usage stay unchanged.

### Record missing usage for a completed print

Open the print in **Projects** on the desktop. When a successful job is linked to a plate, the app checks for missing usage. **Planned filament** is the estimate before printing. **Estimated used** is the estimate recorded for the job.

- **Automatic.** For the most recent job on a printer, the app can compare the G-code attached to the project before printing started with a fresh copy from the printer. The files must be identical. The app also checks the plate, layer count and rolls that fed the printer. The printer must be online with a trusted Bambu Live connection and media access.
- **Update usage.** When a review is needed, select the usage card in the project. Choose the job if several are missing usage. Check the source, plate, layer count and grams per filament, then select **Confirm usage**.
- **G-code file.** If the app cannot verify the source or the files disagree, choose the original `.gcode.3mf` export. Slicing again can change the estimates. In a shared library the paired Host checks the file. If the Host does not confirm the change, select **Refresh** and check the result before trying again.

For an unlinked job, open **Projects → Calendar** and select **Also show recent printer jobs without adding them to Projects**. Pick the date and choose **Update usage** on the job.

The app fills in the existing job using the rolls that fed the printer. **Spool balances stay the same**, even if you moved a roll or corrected its weight manually. The app preserves previously recorded usage.

If you registered the same roll more than once in one slot, the app can assign its usage to the one remaining entry. The printer log must confirm the same physical RFID for each registration. If the evidence is incomplete or conflicting, or several entries still have the tag, the print stays off the list.

### Check remaining weight

For a sample roll in an AMS 3P or 3H, the app uses a fresh direct reading in grams and the reported roll capacity. For example, 247 g on a 250 g roll is 98.8%, even when the printer reports 24%. The app leaves the estimate blank if it has only a percentage for a sample roll.

Plausible AMS readings can correct a roll’s remaining weight independently of print history. At the end of a print the app records the plate estimate once and deducts only the part still due on each identified roll. For example, a 7.68 g plate counts as 7.68 g for the job. If the roll starts without a rounding remainder and an AMS correction has already deducted 5 g during this print, the remaining stock deduction is 3 g.

An AMS that reports grams directly may be slightly above the inventory balance. Once the same RFID roll has fed the print, a fall from 340 g to 333 g can reduce a 330 g balance to 323 g. Repeated readings and rebounds do not count as additional use. The plate calculation credits the decrease already recorded on that roll.

Inventory shows whole grams. The app carries the rounding remainder forward on the same physical roll. Without AMS corrections, ten prints that use 0.40 g each from one roll reduce its remaining weight by 4 g in total. Each job keeps its own 0.40 g estimate. Statistics add the file estimates before rounding the displayed total to whole grams.

Printing while Filament Manager is closed can leave a gap between stock and the next AMS estimate. The app waits for confirmation of a large change on the same RFID roll. A completed reread, use in a later print, or three consistent reports at least five minutes apart can confirm the change. On a 1 kg roll, readings can vary by up to 20 g. This corrects the inventory balance. A print that ran entirely while the app was offline cannot be reconstructed from the weight difference. To accept a fresh estimate yourself, open **Update weight → Use AMS estimate** on the RFID-matched roll.

#### Why job usage and stock can differ

**Estimated used** comes from the sliced plate. Stock also reflects accepted AMS readings during the print. The app settles each roll separately. An extra gram taken from one roll cannot cover another roll's share.

| Material | AMS slot | Estimated used | Stock decrease during print | Extra deduction at finish |
| --- | ---: | ---: | ---: | ---: |
| White PLA | 1 | 10.02 g | 10 g | 0 g |
| Black PLA | 5 | 4.24 g | 4 g | 0 g |
| Red PLA | 2 | 3.37 g | 2 g | 1 g |
| Orange PLA | 3 | 0.67 g | 2 g | 0 g |
| White Support for PLA | 4 | 0.72 g | 1 g | 0 g |
| **Total** | | **19.02 g** | **19 g** | **1 g** |

Here the support roll went from 231 g to 230 g during the print. That covered its full 0.72 g share. The AMS reported two separate drops of 1 g on the orange roll. Only the red roll needed another gram deducted at the end.

**Stock fell by 20 g. The project shows 19.02 g.** You can leave both figures as they are. If you are unsure how much is left on a roll, [check its remaining weight](#check-remaining-weight). If a completed job has no usage, [check the linked print](#record-missing-usage-for-a-completed-print).

### When a roll runs out

After an automatic refill, the AMS may still estimate that the spent roll has filament left, for example 10 g. When Bambu Live receives the printer’s automatic refill message for a known feeding slot, the roll stays assigned with its last recorded weight. If that message is missing, the app can also recognize the handover when the slot runs out and an RFID-identified roll of the same catalog variant takes over within three minutes of the slot emptying in the same print. The assignment survives a restart.

![Printer slots after an AMS refill. Slot 2 retains the registered roll at 0 g and shows the live reading as empty or unknown. Slot 3 shows the replacement roll at 930 g with live RFID.](images/ams-refill-slots.png)

When you clear the material profile for an untagged roll in Bambu Studio while the printer is idle, the roll returns to stock at its recorded weight as soon as the AMS confirms the blank profile. This also applies to a roll you chose from the candidate list. You can assign another roll even while filament is physically present in the slot.

If a partial report omits the roll identity or material details while the last AMS presence mask still shows filament there, the app keeps the assignment until it receives stronger evidence. An assigned roll at 0 g also stays in its slot when the AMS confirms it is empty, even if the handover went unobserved.

The roll appears under low stock when its weight meets your threshold. Once you remove it, you can clear the slot under **Printers** or choose **Mark as used up (empty)** in Inventory. If the AMS reads a different RFID there first, a registered roll takes the slot. An unregistered RFID releases the old assignment.

### Save MQTT diagnostics

**Start capture** in MQTT diagnostics records the status snapshots received by the app. The CSV can miss short-lived fields, intermediate values and repeated reports between updates. On a paired Client, each snapshot contains only the information shared by its Host. A field missing from the export may still have been sent by the printer. A snapshot can also include values carried forward from earlier reports. Choose **Export CSV** before leaving Settings or closing the app to keep the capture.

## Projects and production costs

[![Project library with tags, recent projects and a print in progress on Borealis](images/v0.60.0/projects.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/projects.png)

Open **Library** to search and filter. Choose **Import 3MF** for a new model or **AMS Studio** to plan a palette. The sliders button next to import opens **Project settings**. It contains the 3MF copy preference, print history, tags and Trash.

Inside a project, the file update buttons are at the top. Open **…** for **Manage project**, including saved files, archiving and Trash. Changes save automatically to the active library. If the connection drops before the Host confirms a change, check the project again before repeating the action.

Save the 3MF in Bambu Studio after moving or removing parts. Import it in **Projects** and attach the G-code for per-plate estimates.

**Print profile** below the project name shows the model and nozzle from the file. Under **Printer for next print**, the app suggests a printer when only one matches the model. If several match, choose one. The app remembers your choice for this run. Choosing a different model hides the old time and weight estimates for upcoming plates. Select the correct model in Bambu Studio, slice again and choose **Update G-code**. If the app can verify the same plates and materials, it updates the estimates and keeps your recorded prints. If an older project cannot be verified, use **Update 3MF** with the original project file first.

During a recognised print, **Printing on** shows which printer is running the job. When the run is complete, **Printed on** shows the printers used. Planning another run on a different printer preserves the previous history.

On the Dashboard and in **Projects**, **Printing plate 1** shows which plate is running. The percentage next to the printer tracks that plate. In a three-plate project, **Completed** stays at 0/3 until the first print is recorded.

### Color Studio

Open **Projects → Library → Color Studio → Open 3MF**. You can try an editable `.3mf` downloaded for Bambu Studio before registering it as a project. A G-code export alone cannot be recoloured. If a project already has a saved model, open **Color Studio** inside the project.

1. Drag to rotate, hold Shift and drag to pan, or scroll to zoom. Click the zoom percentage to reset the view. **Print texture** approximates the surface and sheen.
2. Click a colour on the model and choose a swatch. The change applies to every plate using that filament. **Lock color** keeps it in place while **Inspire me** or **Rotate colors** changes the others.
3. Name a variant and choose **Save**. **Saved variants** belong to this file and library on this device, with room for 24 per file. **Compare** shows the original or a saved variant on the left. Both views move together.

For a stock check, choose **Add G-code estimates** and open a matching `.gcode.3mf` with all plates sliced. Color Studio uses the original estimates for preview only. **Only colors with enough on one roll** checks each spool after AMS reservations. It adds up uses of the same material and colour on the selected plate.

**Save 3MF to Downloads** keeps the filename with its `CS-` code. FM reuses an identical copy. If a different file has the same name, FM saves your copy in a new subfolder starting with `FM-Color-Studio-` and leaves the existing file untouched. Embedded thumbnails may still show the original colours. **Plan project** saves the chosen version in Projects. You can retrieve the copy there under **… → Download saved 3MF**.

**Quick print.** Open your copy in Bambu Studio and keep the filename with its `CS-` code. Select the planned printer, slice the plate and check the AMS slot for each colour before sending the job. Leave Filament Manager running with Bambu Live. When it [confirms a match](#link-a-finished-print-to-a-project), it takes the estimates from the printer and counts the finished copy. You can skip **Update 3MF** and **Add G-code estimates**.

**If you change the model or need estimates in advance**, save the editable 3MF in Bambu Studio and slice all plates again. To [keep the project history](#keep-a-design-and-refresh-estimates), use **Update 3MF** in the same project, keep the copy option selected and confirm **Update project**. Attach the new `.gcode.3mf` there with **Add G-code estimates** or **Update G-code**.

### Check filament before printing

Open **Upcoming needs** for the selected printer. Each plate shows what the next copy needs. The total covers the remaining copies and excludes the print already in progress.

| Status | What to do |
| --- | --- |
| **Ready to print** | The correct rolls are loaded and have enough filament. You can start the print in Bambu Studio. |
| **Roll loads** | Check the roll reference and location. Load the suggested roll on the selected printer before starting. |
| **Waiting for current print** | The loaded rolls can cover the planned copies. Wait for the current job to finish. |
| **Needs review** | Check the printer, slot assignment and remaining weight. For **No sliced estimates**, [add the matching export](#keep-a-design-and-refresh-estimates). |
| **Waiting for filament** | Check which material is short and how many grams are available after reservations. Verify the roll and its profile before ordering more. |

If the Dashboard shows **Check upcoming plates**, review **Upcoming needs** and **Suggested order** before the next plate. You can leave the current print running.

**Support for PLA.** The planner recognises `PLA-S` and the Bambu `GFS02` profile as **Support for PLA**. It keeps regular PLA and **Support for PLA/PETG** separate even if all three are white.

Filament 5 in the file can feed from AMS slot 4. If a loaded roll still appears missing, [check the roll linked to the slot](#load-or-identify-a-roll), then refresh **Upcoming needs**.

**TPU in projects.** Filament Manager recognises `TPU-AMS` in the file as **TPU for AMS**. It counts standard TPU and 2.85 mm TPU separately, even when all three have the same colour. On the P3C and H3C, select the slot holding the roll in the integrated AMS, including when you use the bypass. On the P1S, use **EXT** for standard TPU. **TPU for AMS** can use the AMS.

For rolls without RFID, a profile such as **Generic TPU** tells you how the slot is configured. If a plate needs review, check that the correct roll is assigned to the slot and that the printer reports the same material and colour as the project. Only confirmed RFID matches show the **RFID** label.

### Link a finished print to a project

**Automatically link confirmed print matches** is on by default. You can turn it off in **Project settings** on the Host or standalone desktop. This setting is independent of automatic history for unplanned prints.

Keep Filament Manager running on the Host while you print. After following a successful job, the app can count one outstanding copy on a planned plate. The name, plate number and sliced filament estimate must identify a single project. If the app recorded the colors used, they must also match.

**Repeat prints of the same model.** With automatic print history enabled, expand a model in **Library** to see its individual production runs. For example, 3/3 can represent one copy in each of three runs. FM counts each printer job once. If a print has no recorded spool price, FM can estimate its share using a unique matching filament group price. That share appears separately.

When you start a new production run from a history entry, FM can also count a copy printed in another colour or sliced again. Both jobs must be verifiable in the local printer archive. FM checks the MakerWorld model, plate and objects. If a model ID is missing, FM can use an unambiguous match on the plate image, filename and objects. The job must match one open production run on the correct printer. Each job keeps its own usage and linking leaves spool weights unchanged. Select **Undo** to remove an automatic link.

For a saved Color Studio variant without estimates, the app needs access to the printer's G-code. It checks the filename, plate, part count, materials, colours and AMS assignments against the plan. The printer log must confirm the same execution and G-code. Missing evidence leaves the job for review. The link supplies estimated time, layer count when available and grams per colour for the current production run. **Undo** removes the link and its estimates. Recorded printer usage and the saved 3MF stay unchanged.

**Interrupted Color Studio print.** With automatic print history and automatic linking enabled, FM can record a failed attempt on a planned plate even if every color was sent to the same slot. FM must have followed the job from the start and verified the project, G-code and feeding roll. FM can still recognise the attempt after a brief pause before cancellation if it can verify the same print. The attempt contributes to usage and cost. The completed copy count and color plan stay unchanged.

During printing, **Upcoming needs** uses the confirmed printer estimate for further copies of the same plate. If you slice it again with one additional roll of **Support for PLA** or **Support for PLA/PETG**, the app can recognise it when the preset and AMS slot agree. Support appears separately even when the model filament is the same colour. Shortages and uncertain matches still trigger a warning.

- **Linked automatically** appears in **Plate history** and at the top of the project for the latest print within 24 hours. Choose **… → Undo link** next to the print if the link is wrong. Print history and spool weights stay the same. You can review the job manually again.
- When you re-slice under the same filename, the printer may show the previous G-code during warmup. After a successful print, FM can recover usage automatically when the archive captured during the print, the plate, the AMS slots and every spool's RFID agree. FM calculates cost from recorded spool prices. Recovery leaves all spool weights unchanged.
- If FM sees two different files during printing or cannot verify the spools, the conflict stays unresolved. After a successful print, choose **Completed** on the plate to count the copy manually. Check recorded AMS changes before adjusting spool weights.
- If the job belongs to the project but the result is unusable, open **…** next to the print and choose a reason under **Misprint**. The project keeps the usage and cost, and the plate needs another copy.
- Older jobs, uncertain matches and extra copies still need review. Check the finish time before linking a job. Suggestions use up to 150 recent finished jobs with usable evidence from the selected printer.

If you name plate 1 *Lid* in `Box.3mf`, the app can recognize both `Box_Lid` and `Box_plate_1`. Save the plate name in Bambu Studio before importing. The live panel can show the printer’s current job before you confirm a match.

If several versions share a name, the app uses estimates from attached G-code to rule out incompatible versions. Live tracking needs a single remaining match. When you restore a project from the archive, you can still review jobs from the past 24 hours even if automatic history contains an older print with the same name.

**Filament estimates differ** means the name and plate match but the project and the print file predict different filament use. This can happen if you put more copies on the plate. Expand the list to see differences older than 24 hours.

Choose **Review print** and check the part count before linking the job. **Ignore** hides this warning for this job in the project. You can choose **Undo** right away. The printer log stays intact.

- **Link as completed** confirms a print. If you already recorded it manually, the link replaces one manual entry. Choose **Add a print** for a separate copy.
- **Link failed print** includes the attempt in the history and cost report. The plate status and completed count stay unchanged.
- Open **Plate history** on the plate to undo the last change. Project history stays with the library. Linking a job does not deduct filament from inventory a second time.

Open **Production** to compare the planned time and material for successful copies with all recorded attempts. If a set needs one copy of each plate, printing plate 1 twice and plate 2 once gives you one complete set. Elapsed time runs from the recorded start to finish and may include pauses. Durations are added across jobs.

Material cost uses the purchase price, initial weight and recorded use of each spool. If a price is missing, you can add it to the spool later. On the next refresh, FM fills in the missing cost for both manually and automatically linked prints, including failed attempts. All recorded usage must be assigned to spools with a price, currency and initial weight. You do not need to link the print again. Spool balances and costs already saved in the project stay unchanged.

≈ marks estimates. A fraction such as 2/3 means that two of three attempts have data for that field. Cost per complete set requires full price coverage and divides the total material cost, including failures and extra copies, by the number of complete sets. Currencies stay separate. **Estimated price per kg** applies to the remaining prints.

### When the printer finishes but the part is wrong

**Review print** can appear when the app finds one matching completed job after a print. Check the plate number and finish time. Usage swatches come from the rolls recorded against that job and appear only when the color is known.

If plate 3 produced red shoes instead of black ones, choose **… → Wrong color** for the red job. Use **Other defect** for other problems. In **Plate history** you can also flag a previously recorded copy or reverse the decision with **… → Count as completed**. The decision applies only to this project. The printer can report both jobs as successful while only the linked black pair counts toward the target. Time, material and cost for both attempts remain in the report when available.

**Print waste** follows the search and filters in Projects. Select **Archived** to review past production runs. Group waste by cause, printer or project. Open a production run to see the breakdown by plate.

Waste includes failed printer jobs and copies you marked as misprints. An accepted reprint counts only toward production totals. Bars show each group’s share of wasted jobs. A value marked (2/3) includes data from two of three jobs. A dash means the value is unknown.

### Make more copies of a model

Choose **New run** in the project. Check the printer and estimates in the preview. Choose **Cancel** to return without changes, or confirm with **New run** to archive the previous run. The model, production target, queue order and timing preferences carry over. The new run starts with zero completed plates. Previously linked jobs are excluded from suggestions. Start the actual print in Bambu Studio.

To reprint on a different printer, choose it in the preview and confirm **New run**. Select the new printer in Bambu Studio and slice again. If you also changed the layout or number of parts, use **Update 3MF** before adding the new G-code. Keep the same plate numbers so each print stays linked to the right plate.

You can also start with **Update 3MF** on a completed project. If the new file requires a separate run, choose **New run** in the preview. Confirm the printer and run. The file stays selected until you choose **Update project**. Then add the G-code.

If the plate layout is unchanged, you can open the new `.gcode.3mf` file directly. Once the production target is met, Filament Manager previews the new printer and estimates when it recognises a different printer model. Choose **New run** to save them together.

Under **Archived**, each closed run has its own model card. Open a card to review its history, saved print profile, estimates and material costs. Use the button with the latest run number to return to the production plan. **Move to archive** hides the entire model from the default view without starting another run.

### Keep a design and refresh estimates

Save the edited design in Bambu Studio. Open the existing project, select **Update 3MF**, check the printer profile and part counts, then confirm. If the only attempts in this run failed, you can change the layout and retry in the same run. Those attempts keep their recorded usage. If you already printed parts successfully, choose **New run** before changing the layout.

Use **Add G-code estimates** to select the matching `.gcode.3mf` export from Bambu Studio. A plain `.gcode` file lacks the project archive that this step requires. A check mark and **Update G-code** indicate that estimates are linked. The grams apply to the entire plate, including all copies. If the layout changes, export the new plate again.

If a shared library reports an unconfirmed save, choose **Refresh**. Wait for the library to update, then reopen the project. Select the same `.gcode.3mf` again only if the estimates are still missing and the layout is unchanged. Attaching estimates keeps the saved design file.

When you attach a G-code export in a shared library, the app sends it to the paired Host for verification. The app keeps the file checksum and plate data for later usage checks. Saving a separate 3MF copy is optional.

**Automatically save a 3MF copy on import** is on by default. The switch in **Project settings** applies to future imports on this device in the selected library. When updating a model, use the preview to decide whether to replace the saved copy.

For an existing project, choose **… → Save 3MF copy** and select the matching file. Use **… → Download saved 3MF** to retrieve a fresh copy in Downloads. A shared library keeps the copy on the Host. Full backups include it from format v2 onwards.

### Collect prints without planning

On the Host or a standalone computer, open **Projects → Library → Project settings** and enable **Create projects automatically when unplanned prints start**.

When Bambu Live identifies a new print on a trusted printer, it appears under **In progress**. FM keeps existing plans and creates a separate card for each unplanned attempt. Open the card to follow progress. It stays under **In progress** through pauses and connection drops.

Once the printer confirms the outcome, the same card moves to **Completed** or **Failed**. Cancelled attempts do not count as finished copies. FM follows up on the card even after a restart or if you turn off automatic creation during the print. The project uses the printer log without deducting filament again.

With printer media enabled, FM shows the plate preview under **In progress** as soon as it becomes available. FM looks for the original 3MF in **Downloads** and its immediate subfolders on the Host or standalone computer. When the MakerWorld model and profile IDs both match and the cover is unambiguous, the card uses the original cover. Otherwise it uses the plate preview. Open the card during the print to see the plate in your chosen colors.

The lookup runs locally. FM saves the pictures in the project library where connected clients can also see them. The original file stays untouched. A cover photo you choose from the album takes priority.

FM also checks the last 150 finished jobs per trusted printer and imports successful unplanned prints you missed. Open one to add photos or start a **New run**. The printer log cannot recover an editable 3MF.

Expand **Prints with the same name** to open individual jobs grouped by descriptive name, printer and plate number. A group can contain different revisions. Time and weight totals appear when every job has the corresponding measurement.

If you rename a printer in Filament Manager, its earlier and later prints appear under the new name. The app uses the printer ID to keep different printers with the same name separate. For older entries without a printer ID, the app looks up the exact job in the library’s print log. If it cannot find that job, the entry keeps its saved name.

When the name contains only slicer settings, the title shows the filament or printer and the finish time. You can still search for the original name. Use the pencil to rename an individual print. Known automatic calibration jobs are excluded from project history.

Turning off collection keeps the projects already added to your library.

### Archive and Trash

- Choose **… → Move to archive** to keep a project and stop tracking it. You can find it under **Archived**.
- Choose **… → Move to Trash** and confirm to remove a project from the list. All production runs, photos and the saved 3MF copy stay together. Choose **Undo** to bring it back immediately.
- Later, go to **Projects → Library → Project settings → Trash** and choose **Restore**. Removed AMS projects appear here too. If a new AMS project has the same name, rename the active project first.
- **Delete permanently** requires a second confirmation. Trash never empties automatically. Changes affect everyone using the library. The printer log, external source files and previous backups remain intact.

### Inspiration and Calendar

Open **Projects → Inspiration** to rediscover prints through your own photos, colors and notes. Suggestions change daily and take favorites and prints from the same month in previous years into account. Choose **Show another** to keep browsing. A new library may show planned models until you have accepted prints.

In **Projects → Calendar**, the numbers show prints per day. Choose a date to see accepted prints, misprints and failed attempts. Open a recorded job to return to its production run. Use the arrow keys to move between dates or pick a month from the menu. Times are local.

Select **Also show recent printer jobs without adding them to Projects** to include available entries from trusted Bambu printers. This temporary view creates no projects and counts each printer job only once. A completed job in the printer log means the printer finished. You still decide whether the result is usable.

### Name a 3MF project

Open the project, select the pencil next to the filename, enter a name and select **Save**. You can search for either the project name or the original filename in the project list and gallery.

The name applies to all runs of this model in the current library. The file and printer job links stay unchanged. Select the pencil and **Restore · 3MF** to use the filename again.

### Recently used

Under **Projects → Library → All**, find shortcuts to the last three projects you opened or saved on this device in the current library. A 3MF shortcut shows the run number and status. If you open an archived run, the shortcut returns to that run. AMS projects open in AMS Studio.

The row hides when you search, select another filter or already see the same projects in a small library. Each project has one shortcut regardless of how many runs it has.

### Project tags

Select the tag icon next to the star on a 3MF or AMS Studio card. Choose an existing tag or enter a new one, such as “🎄 Christmas”. Select **Add** to enter more tags and **Save** when done. Each project can have up to 12 tags. Deselect a tag and save to remove it from just that project.

Select a tag above the project list or in the project gallery to filter. Select it again to clear the filter. In the project list, you can combine the filter with search and favorites. Tags are stored in this library and apply to all runs of the project. To rename, recolor or remove a tag across the library, open **Project settings → Manage tags**. Check how many projects the change affects before saving.

### Favorites

Select the star on a 3MF or AMS Studio card in **Projects**. Choose **Favorites** to browse or search your starred projects. Select the star again to remove it.

Stars are saved in the current library. A 3MF project keeps its star through new runs and archiving. Each project appears once in Favorites. Find earlier runs under **Archived**.

### Project gallery

Open **Projects → Gallery** to browse accepted prints. Choose a year or search by filename. Each project has one card per month with prints, including archived runs. The date shows the latest accepted print that month. **2×** means you accepted two copies of that plate. Misprints remain in the history.

Select **Project album** to browse the monthly photos. Select a flag to jump to the project and month of print 1, 10, 25, 50 or any multiple of 100. Numbering and totals follow the year, tag and search filters. A printer job linked to several projects counts once in the album total.

The album shows material use and time for accepted prints with recorded values. ≈ indicates an estimate and (2/3) means two of three prints have data. Project photos follow the model across months. Dates refer to the prints. Select **Project album** again to return to the full gallery.

Select the image or a plate to enlarge it. Switch between the cover and the plates or open the relevant production run. Default images come from the 3MF file and may differ from the actual print. If the cover is missing, the gallery shows an available plate preview or a placeholder.

### Project memories

Open a current or archived production run and select **Project memories**. Browse your photos, the 3MF cover and previews of plates with recorded attempts. Photos belong to the whole project. Dates, print time, filament use and material cost apply to the selected run.

After recording prints, select **Print waste** to find misprints and failed jobs in the plate history. Totals still include all attempts. **2/3** means two out of three jobs have data for that value. **≈** marks estimates and **—** means no data is available.

Use **Project note** to record settings, color choices and what to change next time. Notes save automatically in the library for the selected run. When you start a new run, expand the previous run’s note below the empty field. You can also edit notes in archived runs.

### Add your own project photos

On your computer, open the project and choose **Project photos → Choose photo**. You can also transfer a photo from a paired phone.

1. In Companion, open **Printers → Project photos**. Try **Take photo**. If the camera does not open, use your camera app first and then **Choose photo**.
2. Check the preview and tap **Send photo**. Use only a trusted network. HTTP sends the image and code without encryption.
3. Enter the one-time code under **Project photos** in the correct project on your computer. Select **Get photo** within ten minutes. Retrieving the photo uses up the code.
4. Select **Save** or **Use as cover**. Select **Restore · 3MF** to return to the original cover.

The album is stored in the active library and applies to all runs of the project. The app saves a resized copy and leaves the 3MF file untouched. Keep your original photo.

Select **Crop photo** on an uploaded image. Move or resize the frame, choose a fixed aspect ratio if needed and select **Save**. To return to the full library image, open the editor again and choose **Restore**.

## Statistics

[![Filament use by material and colour over 12 months](images/v0.60.0/statistics.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/statistics.png)

Follow consumption, inventory value and printer use. Select a period to see the figures behind your workshop activity.

### My print year

Choose **Statistics → My print year** and select a calendar year. Select a month to see the job count on each active date. The palette ranks known colour codes by recorded filament weight. Other statistics tabs keep your selected reporting period.

**My year in 3D printing** highlights the most used color by recorded weight. Spools with the same color code count together. If several names share that code, the code is displayed. The color strip shows the share of recorded weight for each known color.

Select **Year poster** to create a portrait A4 poster. Enter your own headline or leave it blank for the default title. Choose a light or dark background and one of five palettes. **Full year** shows annual figures and the color strip regardless of the pictures you select.

[![Year poster preview with print statistics, a custom headline field and colour palettes](images/v0.50.0/poster.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/refs/tags/v0.50.0/docs/images/v0.50.0/poster.png)

Select up to five projects from the year’s mosaic. If five are already selected, deselect one before adding another. **Favorites** replaces the selection with up to five of the year’s favorite projects ranked by accepted plates. Select the crown beside a project to make it the main image. With no images selected, the poster displays a graphic.

Turn on **Project photos** to prefer personal photos. If the featured project has photos, choose one or use its 3MF preview when available. **Project name** adds captions. Both options start off. **Restore** resets the poster without changing the projects.

Choose **Selected projects** to calculate monthly job counts, print time, filament use and material cost for the selection in that calendar year. Totals include rejected and failed prints. A printer job linked to multiple projects counts once. Costs stay separate by currency. A dash indicates missing data. “2/3 jobs” means the figure covers two out of three jobs.

Under **Poster templates**, enter a template name and choose **Save**. Select a saved template to reuse its headline, color theme, statistics mode and project order. Templates stay on this device for the current library. When you switch years, only projects in the new year’s mosaic are available. The count beside the template shows how many were found. The app recalculates all figures. Turn personal photos and project names back on if you want to include them. Replacing or removing a template requires confirmation.

Choose **Save PNG to Downloads** to save a local 2480 × 3508 pixel file at 300 dpi. Check the images and names before sharing the file.

The mosaic shows each 3MF project in the library with accepted prints in the selected year once. The project with the most accepted plates appears first. Browse with the arrows and select a picture to open the project album at the last month with an accepted plate for that project that year. Personal project photos may come from a different year.

The calendar counts finished printer jobs on their local finish date and manually logged jobs on their recording date. Each job counts once regardless of how many spools it used. Only jobs with known durations contribute to print time and the longest print. Each spool marked empty counts once per year.

The project card uses projects in the active library, including archived runs. A project counts once in the year its last required accepted plate was printed. The largest project has the most accepted plates that year. The parts estimate uses the 3MF object list. Skipped objects and assemblies may affect the estimate. If older imports lack object counts, the card shows how many plates have data.

### Production

Choose **Statistics → Production** and a reporting period. The view includes jobs recorded in projects in the current library, including archived runs. Choose 12 months to compare months with recorded jobs. Printer jobs use the time they finished and manual entries use the time you recorded them.

In **My print year · Projects**, longer colored segments mean more jobs that month. Select a month to see its projects, print days and waste. The trophy returns you to the busiest month in the displayed year within the reporting period. Ties favor the most recent month.

The wheel follows the reporting period and selected tag. For periods spanning multiple years, switch between years with recorded jobs. Choose January–December from the menu to apply a full calendar year to the entire report.

Under **Project tags**, select a card to filter the details below. Choose **All** to see the entire period again. Current tags also apply to archived runs. A print tagged both “Christmas” and “Gifts” appears on both cards and counts once in the overall total.

A set counts in the period of the last required successful plate in the same run. If you printed three plates in November and the fourth in December, December gets one complete set. Filament use, print time and material cost follow the jobs recorded in each month, including rejected prints. The green part of the bar shows accepted jobs and the orange part shows waste.

**Waste by weight** shows the share of recorded material used by failed jobs and rejected prints. Accepted reprints contribute to total use. The period percentage uses combined weights. A dash means there is insufficient data. For partial coverage, (2/3) means two of three jobs have data. Material costs use recorded purchase prices and keep currencies separate.

The filament list counts each recorded filament once per failed or rejected print, even if several rolls of the same type and colour were used. A multicolour print can appear in several rows. **Unknown** includes jobs without saved filament names, including older links. The ranking shows how often a filament was present when something went wrong. The cause could be a choice of the wrong colour, for example.

## Settings

[![General settings with theme previews and language selection](images/v0.60.0/settings.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/settings.png)

Choose language, theme, low-stock limits and filament defaults. Enable optional Bambu Live and library sharing when you need them.

Under **Settings → General → Help**, **Product tour** opens the latest screenshot gallery. **User manual** shows the installed version and opens its guide. **Latest user guide** includes recent corrections and may describe features coming in a later release. Test and development builds link straight to the latest guide.

In 0.50.0 the help links still open the documentation from that release. You can always find the [current gallery and guides on GitHub](https://github.com/bliatun-code/Filament-Manager/blob/main/README.md).

## Companion in the browser

[![Spool inventory in a desktop browser](images/v0.60.0/companion-desktop.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/companion-desktop.png)

Enable Companion under Library & web app, then open a pairing link or scan its QR code. Approved browsers use the same library and can be revoked from the Host.

New devices can change the library. To let a device look but not change anything, turn on **Read-only access** for it under **Paired clients** on the Host. It applies at once, also to paired desktop Clients. The device can still see and export everything.

## Companion on a tablet

[![Print progress and loaded spools for Borealis on a tablet](images/v0.60.0/companion-tablet.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/companion-tablet.png)

Use the tablet layout to check printer slots and select filament beside the printer. The Host must stay running and reachable on your local network.

## Companion on a phone

[![Spool inventory on a phone](images/v0.60.0/companion-mobile.png)](https://raw.githubusercontent.com/bliatun-code/Filament-Manager/db613b5a7ad2aed0d300133a1ab6d1377ed109fa/docs/images/v0.60.0/companion-mobile.png)

Find a spool, update its weight or handle a loan from your phone. The list beside the search field can show only spools that are low, loaned out or loaded in a printer. To look up a Bambu roll, type the five-digit Filament Code in the catalog search. Use the [desktop scanner](CAMERA_AND_BATCH_SCANNING.md) for box barcodes. You can also [take project photos](#add-your-own-project-photos) on your phone. **History** in the roll details starts with the latest weight check. Tap the button with a plus sign to see the older ones.

If access is lost, request it again and enter the six-digit code after approval in the Host app.

## Keep weights and data useful

Weighing is optional when you swap rolls, including Generic and eSUN rolls. To record a scale reading, choose **Update weight** on the loaded roll or open the roll in Inventory after unloading it. Enter the total weight including the spool, and check the empty spool’s tare. If no tare is saved, the app says so, because the spool itself would otherwise count as filament. The app subtracts the tare and saves the remaining filament weight. This corrects the roll’s inventory balance. In the roll details, the weight is saved on its own when you choose **Update weight**. **Save roll changes** covers the other fields.

## Renew access or make a backup

Approved browsers renew automatically, with a rolling one-year lifetime.
A recovery code is valid for five minutes and at most three attempts; approve
only devices you recognize. The original pairing link/QR route remains available.

Before updating, open **Settings → Program maintenance** and choose **Export full backup (JSON)**. On a paired Client, the Host creates the backup and the Client downloads it. Choose **Validate backup file** and open the downloaded file to check the saved copy. Keep it in a private location.

Update the Host first, then the Clients. Make a new v2 backup and check the project, photo, saved 3MF and archived plate counts. Format v2 also includes project plans, print history, inventory, configured printers and Trash. External files, credentials and device pairings stay outside the backup.

A v1 backup contains no project data. Restore it in a new, empty library before enabling automatic print history. Even when the project list is empty, enabled history, archived plates or projects in Trash can block a restore. If the project is still in Trash, use **Restore** there. Use a build that supports Trash when opening backups containing those projects.

### Automatic backups

Open **Settings → Library & web app → Library status → Manage backups**. The computer that owns the library runs the schedule. The Client can be closed. Update both desktops to use remote management. A folder already configured under App maintenance is available here too.

1. **On the Host** or standalone computer, create a private folder, preferably on a separate drive. Under **Add a backup folder**, enter its full path and select **Add**. Skip this step if the folder is already listed.
2. **On a paired desktop Client**, open **Manage backups** to see its code. On the Host, expand **Client access to backups**, compare the codes and choose **Allow access** only for the intended device. Confirm, then choose **Refresh status** on the Client. This grant lets the Client change the schedule and download full copies from the listed folders. The Host can revoke it at any time.
3. **On either desktop**, select a folder and confirm **Use this folder**. A successful first copy activates the schedule. Check the latest time, size and free space on the destination drive.

While running, Filament Manager creates an **unencrypted** copy once per UTC day and keeps seven daily copies and up to four older weekly copies. **Back up now** creates a fresh copy in the current folder, even with the schedule off. A new copy replaces the previous daily copy for the same UTC date. **Turn off** stops the schedule and keeps existing files.

Under **Saved backups**, choose **Validate backup file** to check a copy on the Host or **Download copy** to save it on this desktop. Store downloads privately. Switching folders leaves existing files in place. Only the Host or standalone computer can add or remove folders. Removing a folder from the list leaves its files on disk.

While offline, a paired Client may show a labelled summary from the current session. Reconnect to manage backups. If the Host does not confirm a change, use **Refresh status** and check the result before retrying.

### Edit inventory in a spreadsheet

Open **Settings → Program maintenance** and choose **Export inventory CSV** to save one row per roll. Edit the file and bring it back with **Import backup/data file**. A row with a known `spool_id` updates that roll, and a new ID creates one. Rolls missing from the file stay as they are. Export a full backup first.

Files saved with semicolons work as well. In those files, the app reads prices such as `249,50`, dates such as `30.09.2026` and the translated TRUE and FALSE from Excel. A price such as `1.250` stops the import because it could mean two different amounts.

Save the file as **CSV UTF-8**. The app refuses other encodings, because letters such as å and é would be lost.

### Recovery

**Restore a missing project** lists model filenames and short IDs for projects absent from this same library. Choose a v2 backup, select a project and press **Restore**. This recovers the project’s own records, photos and any saved 3MF. Inventory and shared printer history stay unchanged.

**Full restore** replaces the library. Export a fresh backup first. Validate the file, import it on the Host or standalone computer and confirm. Check printer connections, Client pairing and automatic backup settings afterwards. The backup folder and schedule do not transfer to a new library.
