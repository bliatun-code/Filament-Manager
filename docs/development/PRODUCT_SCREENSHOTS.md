# Product screenshots for the README and user guides

## Choose what to replace

Refresh the gallery when a significant visual change makes a published image
outdated. Start with the [README gallery](../../README.md) and the corresponding
images in the [English](../USER_GUIDE.md) and [Norwegian](../BRUKERVEILEDNING.md)
guides. If only one view changed, replace just that view in the languages and
layouts that show it. For each shot, identify what a reader should be able to see.

## Prepare the running app

1. Open the build being documented in the maintainer's configured Filament
   Manager environment. Use the real printers and their names, the full spool
   inventory, and the maintainer's recorded consumption history. Capture the
   interface as the app renders it, with readings from the physical printer.
   For Companion, open the browser against that same Host.
2. Set the app language to **English** for the README and English guide. Select
   **Norsk (bokmål)** for the Norwegian guide. Set the language in Companion
   when capturing the browser. Match the theme to the adjacent gallery images
   so the reader can compare views.
3. On the Dashboard, dismiss **Getting started** with **Dismiss checklist**.
   Select the printer that will run the job. Confirm **Bambu Live** is
   connected and enable **Model and camera** for that printer on the Host or
   standalone app. See the [Control room guide](../USER_GUIDE.md#control-room).
4. **Ask the maintainer to start a print** and wait for confirmation that the
   printer is printing. If a print is already running, confirm which job and
   plate it is. Check that Filament Manager shows the same job and that fresh
   MQTT updates arrive, for example by watching the layer or progress advance.
   For a **Model** shot, wait for the current plate's preview. For a **Camera**
   shot, wait for a new frame and check that its timestamp advances. After an
   app or Host restart, repeat these checks before capturing.

## Capture each view

| View | What to verify in the frame |
| --- | --- |
| Dashboard and Printers | The selected printer is actively printing. The job, Live readings and the model or camera view being illustrated are visible and current. |
| Inventory | Select **All**, clear the search and reset active filters. Check the count against the full inventory before framing the overview. |
| Consumption and Statistics | Use the maintainer's real history. Choose a period with representative bars and include the period, bars and units in the frame. |
| Companion | Open the intended view on the paired browser and verify that it shows the same library. Capture the actual viewport at the desktop, tablet or phone size being illustrated. |

Save draft PNGs under the ignored `tmp/product-screenshots/` directory. On
macOS, run the following from the repository root, then click the Filament
Manager window to capture an English Dashboard draft.

```sh
mkdir -p tmp/product-screenshots/en tmp/product-screenshots/nb
screencapture -i -W -o -t png tmp/product-screenshots/en/overview.png
```

Crop the desktop window chrome and preserve the app content. Match the
proportions of the adjacent images and adjust the height if the feature needs
more room. Use the published dimensions below as a framing guide for both
languages. Keep the original pixels and avoid cutting through rows or charts.

| Desktop view | Published PNG size |
| --- | --- |
| [Control room, model](../images/v0.39.0/overview.png) | 3420 × 2055 |
| [Control room, camera](../images/v0.39.0/overview-camera.png) | 2400 × 1599 |
| [Inventory](../images/v0.40.0/inventory.png) | 2400 × 1523 |
| [Printers](../images/v0.40.0/printers.png) | 2400 × 1548 |
| [Project library](../images/v0.50.0/projects.png) | 2400 × 1382 |
| [Year poster](../images/v0.50.0/poster.png) | 2400 × 1550 |
| [Statistics](../images/v0.40.0/statistics.png) | 3420 × 2146 |
| [Settings](../images/v0.40.0/settings.png) | 2400 × 1379 |
| [Companion in a desktop browser](../images/v0.39.0/companion-desktop.png) | 1440 × 1000 |

Keep the real printer names, inventory, charts and Live readings visible.
Withhold the names of people the maintainer has lent filament to **or borrowed
filament from**. Check **Recent Activity** on the Dashboard as well as loan
rows and spool details. Frame the name out if possible. If it falls inside
the needed view, cover just the name with an opaque mask on the export and
save a flattened PNG. Leave the underlying library records intact.

### Reproduce the Companion phone and tablet images

The original English and Norwegian captures show the real Companion page at
the viewport sizes below. The published PNGs place that viewport at its
original scale inside a generic device frame. Compare the result with the
published [phone](../images/v0.39.0/companion-mobile.png) and
[tablet](../images/v0.39.0/companion-tablet.png) captures.

| Device and view | Viewport | Top-left on canvas | Bezel including outline | Corner radius, body / screen (approx.) |
| --- | --- | --- | --- | --- |
| Phone, Inventory | 390 × 844 | x = 286, y = 198 | 13 px | 44 / 31 px |
| Tablet, Printers | 834 × 1112 | x = 64, y = 64 | 21 px | 35 / 17 px |

1. Open the paired Companion in Chrome. In DevTools, turn on the device
   toolbar, choose **Responsive**, enter the portrait dimensions above and set
   the device pixel ratio (DPR) to **1**. Leave the browser's device frame off.
   [Chrome device mode](https://developer.chrome.com/docs/devtools/device-mode)
2. Select the intended language and view. Verify that navigation is along the
   bottom on the phone and across the top on the tablet. Confirm the live job
   again if it is in the shot. From the device toolbar's **More options**,
   choose **Capture screenshot**. Check that the saved image is exactly the
   viewport size in the table.
3. In an image editor, create a **962 × 1240 px** canvas with background
   `#1E2933`. Center a rounded device body filled with `#05080C` and a 2 px
   inside outline in `#74818B`. Extend the body around the screen by the bezel
   width in the table. Place the viewport at the listed coordinates at 100%
   scale, clip its corners to match the published reference and export a
   flattened PNG. Use the same frame for both languages.

## Approve and publish the selected images

1. Show the **final PNGs** to the maintainer at full size and at README preview
   size. Check legibility, cropping, language, loan names and whether the
   feature identified for each shot is visibly active. Retake a stale frame,
   placeholder or wrong plate. **Wait for the maintainer's approval of the
   images before committing them.**
2. Place approved English PNGs under `docs/images/<version>/` and Norwegian
   PNGs under its `nb/` directory, using the existing filenames for each view.
   Keep the README and guide image sources relative. Link each thumbnail to
   the same PNG on `raw.githubusercontent.com`. Prefer a tag or commit that
   contains the image so the link survives later gallery changes. GitHub can
   show an error for relative links ending in `?raw=true`. Click the thumbnail
   on GitHub to check that it opens the original in the correct language.
   Check the [translation glossary](LOCALIZATION.md), [translator notes](../../localization/message-context.json)
   and this guide for links to replaced images. Before removing an old gallery,
   search the repository for its path and verify the replacement links in both languages.
3. Keep the README gallery easy to scan. Update its short caption and alt text
   only where the picture or its meaning changed. Describe what the reader
   sees in the current app in one short sentence. Put instructions in the
   guide and feature announcements in the release notes.
