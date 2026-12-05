use super::*;

fn palette(brand: &str, colors: &[(&str, &str)]) -> InventoryColorPalette {
    InventoryColorPalette {
        brand: brand.into(),
        colors: colors
            .iter()
            .map(|(name, hex)| InventoryColor {
                name: (*name).into(),
                hex: (*hex).into(),
            })
            .collect(),
    }
}

#[test]
fn batch_exports_distinct_binary_palettes_without_replacing_files() {
    let downloads = tempfile::tempdir().unwrap();
    let palettes = [
        palette("One/Two", &[("Copper", "#972B13")]),
        palette("One:Two", &[("Grey", "#c0c0c0")]),
    ];
    let first = write_palettes(downloads.path(), &palettes).unwrap();
    let second = write_palettes(downloads.path(), &palettes).unwrap();
    assert_ne!(first, second);
    for folder in [&first, &second] {
        assert_eq!(folder.parent(), Some(downloads.path()));
        for name in [
            "Filament Manager - One-Two.clr",
            "Filament Manager - One-Two (2).clr",
        ] {
            let bytes = fs::read(folder.join(name)).unwrap();
            assert!(bytes.starts_with(b"bplist00"));
            let archive = Value::from_reader(io::Cursor::new(bytes)).unwrap();
            assert_eq!(
                archive.as_dictionary().unwrap()["$archiver"].as_string(),
                Some("NSKeyedArchiver")
            );
        }
    }
}

#[test]
fn invalid_colors_leave_no_partial_export() {
    let downloads = tempfile::tempdir().unwrap();
    for invalid in [
        palette("B", &[("White", "#FFFFFZ")]),
        palette("B", &[("Same", "#000000"), ("Same", "#FFFFFF")]),
        palette("B", &[]),
    ] {
        assert!(write_palettes(
            downloads.path(),
            &[palette("A", &[("OK", "#121212")]), invalid]
        )
        .is_err());
        assert_eq!(fs::read_dir(downloads.path()).unwrap().count(), 0);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn appkit_decodes_ordered_swatch_names_and_bambu_studio_rgb_bytes() {
    use objc2::AnyThread;
    use objc2_app_kit::{NSColorList, NSColorSpace};
    use objc2_foundation::NSString;

    let downloads = tempfile::tempdir().unwrap();
    let colors = [
        ("Copper", "#972B13"),
        ("Gold Silver", "#CAC6BB"),
        ("Blå · 灰", "#00fF80"),
    ];
    let folder = write_palettes(downloads.path(), &[palette("eSUN", &colors)]).unwrap();
    let path = folder.join("Filament Manager - eSUN.clr");
    let list = NSColorList::initWithName_fromFile(
        NSColorList::alloc(),
        &NSString::from_str("Filament Manager - eSUN"),
        Some(&NSString::from_str(path.to_str().unwrap())),
    )
    .unwrap();
    let keys = list.allKeys();
    assert_eq!(keys.len(), colors.len());
    for (key, (name, hex)) in keys.iter().zip(colors) {
        assert_eq!(key.to_string(), name);
        let color = list
            .colorWithKey(&key)
            .unwrap()
            .colorUsingColorSpace(&NSColorSpace::genericRGBColorSpace())
            .unwrap();
        let [r, g, b, a] = [
            color.redComponent(),
            color.greenComponent(),
            color.blueComponent(),
            color.alphaComponent(),
        ]
        .map(|channel| (channel * 255.0).round() as u8);
        assert_eq!(format!("#{r:02X}{g:02X}{b:02X}"), hex.to_uppercase());
        assert_eq!(a, 255);
    }
}
