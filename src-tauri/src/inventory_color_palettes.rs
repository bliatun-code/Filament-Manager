use crate::app_error::{coded_command_error, document_command_error};
use plist::{plist, Uid, Value};
use serde::Deserialize;
use std::collections::HashSet;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use tauri::Manager;

#[derive(Deserialize)]
pub(crate) struct InventoryColorPalette {
    brand: String,
    colors: Vec<InventoryColor>,
}

#[derive(Deserialize)]
struct InventoryColor {
    name: String,
    hex: String,
}

fn add_object(objects: &mut Vec<Value>, value: Value) -> Value {
    let uid = Value::Uid(Uid::new(objects.len() as u64));
    objects.push(value);
    uid
}

fn color_list_archive(colors: &[InventoryColor]) -> Result<Value, String> {
    let invalid = || coded_command_error("export.invalid_payload");
    if colors.is_empty() {
        return Err(invalid());
    }
    // NSColorList archives two ordered NSMutableArrays under NSKeys and NSColors.
    let mut objects = vec![Value::from("$null")];
    let array_class = add_object(
        &mut objects,
        plist!({
            "$classname": "NSMutableArray",
            "$classes": ["NSMutableArray", "NSArray", "NSObject"]
        }),
    );
    let color_class = add_object(
        &mut objects,
        plist!({
            "$classname": "NSColor",
            "$classes": ["NSColor", "NSObject"]
        }),
    );
    let mut keys = Vec::new();
    let mut values = Vec::new();
    let mut seen_names = HashSet::new();
    for color in colors {
        if color.name.trim().is_empty() || !seen_names.insert(&color.name) {
            return Err(invalid());
        }
        let hex = color.hex.strip_prefix('#').ok_or_else(invalid)?;
        if hex.len() != 6 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(invalid());
        }
        let [_, red, green, blue] = u32::from_str_radix(hex, 16)
            .map_err(|_| invalid())?
            .to_be_bytes();
        // Bambu Studio's macOS picker reads calibrated RGB. An sRGB archive
        // converts to different channel values when Studio sets the AMS color.
        let [r, g, b] = [red, green, blue].map(|channel| f64::from(channel) / 255.0);
        let key = add_object(&mut objects, Value::from(color.name.as_str()));
        let value = add_object(
            &mut objects,
            plist!({
                "$class": color_class.clone(),
                "NSColorSpace": 1,
                "NSRGB": Value::Data(format!("{r:.10} {g:.10} {b:.10}\0").into_bytes())
            }),
        );
        keys.push(key);
        values.push(value);
    }
    let keys = add_object(
        &mut objects,
        plist!({"$class": array_class.clone(), "NS.objects": keys}),
    );
    let values = add_object(
        &mut objects,
        plist!({"$class": array_class, "NS.objects": values}),
    );
    Ok(plist!({
        "$archiver": "NSKeyedArchiver",
        "$version": 100000,
        "$top": {"NSKeys": keys, "NSColors": values},
        "$objects": objects
    }))
}

fn new_palette_file(folder: &Path, brand: &str) -> io::Result<File> {
    // Keep non-ASCII brand names and reserve space for the prefix, extension and suffix.
    let mut stem = String::new();
    for c in brand.trim().chars() {
        let c = if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
            '-'
        } else {
            c
        };
        if stem.len() + c.len_utf8() > 150 {
            break;
        }
        stem.push(c);
    }
    let mut number = 1;
    loop {
        let suffix = if number == 1 {
            String::new()
        } else {
            format!(" ({number})")
        };
        let path = folder.join(format!("Filament Manager - {stem}{suffix}.clr"));
        match File::create_new(path) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => number += 1,
            result => return result,
        }
    }
}

fn write_palettes(downloads: &Path, palettes: &[InventoryColorPalette]) -> Result<PathBuf, String> {
    if palettes.is_empty()
        || palettes
            .iter()
            .any(|palette| palette.brand.trim().is_empty())
    {
        return Err(coded_command_error("export.invalid_payload"));
    }
    let save_error = |e| document_command_error("export.write_failed", "Save color palettes", e);
    fs::create_dir_all(downloads).map_err(save_error)?;
    // Each export owns a fresh directory. On failure TempDir removes the whole batch.
    let folder = tempfile::Builder::new()
        .prefix("Filament Manager - Bambu Studio Palettes ")
        .tempdir_in(downloads)
        .map_err(save_error)?;
    for palette in palettes {
        let archive = color_list_archive(&palette.colors)?;
        let file = new_palette_file(folder.path(), &palette.brand).map_err(save_error)?;
        archive.to_writer_binary(&file).map_err(|error| {
            document_command_error("export.write_failed", "Write Apple color list", error)
        })?;
        file.sync_all().map_err(save_error)?;
    }
    Ok(folder.keep())
}

#[tauri::command]
pub(crate) async fn export_inventory_color_palettes(
    app: tauri::AppHandle,
    palettes: Vec<InventoryColorPalette>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let downloads = app.path().download_dir().map_err(|e| {
            document_command_error("export.downloads_unavailable", "Locate Downloads folder", e)
        })?;
        Ok(write_palettes(&downloads, &palettes)?
            .to_string_lossy()
            .into_owned())
    })
    .await
    .map_err(|e| document_command_error("export.write_failed", "Run color palette export", e))?
}

#[cfg(test)]
#[path = "inventory_color_palettes_tests.rs"]
mod tests;
