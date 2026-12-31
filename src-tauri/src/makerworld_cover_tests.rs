use super::*;
use std::{fs, io::Write};
use zip::{write::SimpleFileOptions, ZipWriter};

const MODEL: &str = r#"<model>
    <metadata name="DesignModelId">USa12345</metadata>
    <metadata name="DesignProfileId">1234</metadata>
    <metadata name="DesignRegion">US</metadata>
    <resources/>
</model>"#;

fn archive(model: &str, images: &[(&str, &[u8])]) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file("3D/3dmodel.model", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(model.as_bytes()).unwrap();
    for (name, data) in images {
        zip.start_file(*name, SimpleFileOptions::default()).unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn png(color: u8) -> Vec<u8> {
    let mut png = Vec::new();
    png::Encoder::new(&mut png, 1, 1)
        .write_header()
        .unwrap()
        .write_image_data(&[color])
        .unwrap();
    png
}

#[test]
fn requires_both_unique_model_fields_and_no_external_references() {
    let read = |xml: &str| identity(&archive(xml, &[]));
    assert_eq!(
        read(MODEL),
        Some(MakerWorldIdentity {
            model: "USa12345".into(),
            profile: "1234".into(),
            region: Some("US".into()),
        })
    );
    assert!(read(&MODEL.replace("DesignRegion", "Other"))
        .unwrap()
        .region
        .is_none());
    for invalid in [
        MODEL.replace("DesignModelId", "Other"),
        MODEL.replace("DesignProfileId", "Other"),
        MODEL.replace("1234</metadata>", "0</metadata>"),
        MODEL.replace("USa12345", "../other"),
        MODEL.replace(
            "<resources/>",
            r#"<metadata name="DesignModelId">Other</metadata>"#,
        ),
        format!("<!DOCTYPE model>{MODEL}"),
        format!("<model><resources>{MODEL}</resources></model>"),
        format!("{MODEL}{}", " ".repeat(MAX_MODEL)),
    ] {
        assert!(read(&invalid).is_none());
    }
    assert!(identity(b"not a zip").is_none());
}

#[test]
fn requires_exact_pair_and_region_and_one_unambiguous_picture() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path();
    let wanted = identity(&archive(MODEL, &[])).unwrap();
    let (a, b) = (png(1), png(2));
    for (n, xml) in [
        MODEL.replace("USa12345", "USa12346"),
        MODEL.replace("1234</metadata>", "01234</metadata>"),
        MODEL.replace(">US<", ">CN<"),
    ]
    .iter()
    .enumerate()
    {
        fs::write(
            path.join(format!("unrelated{n}.3mf")),
            archive(xml, &[(COVERS[0], &b)]),
        )
        .unwrap();
    }
    fs::write(
        path.join("bad.3mf"),
        archive(MODEL, &[(COVERS[1], b"invalid")]),
    )
    .unwrap();
    assert_eq!(find_cover(path, &wanted), None);
    let sub = path.join("models");
    fs::create_dir(&sub).unwrap();
    fs::write(
        sub.join("original.3MF"),
        archive(MODEL, &[(COVERS[0], &a), (COVERS[1], &b)]),
    )
    .unwrap();
    assert_eq!(find_cover(path, &wanted), Some(a.clone()));
    let duplicate = path.join("other.3mf");
    fs::write(
        &duplicate,
        archive(MODEL, &[(COVERS[0], b"bad"), (COVERS[1], &a)]),
    )
    .unwrap();
    assert_eq!(find_cover(path, &wanted), Some(a));
    fs::write(&duplicate, archive(MODEL, &[(COVERS[1], &b)])).unwrap();
    assert_eq!(find_cover(path, &wanted), None);
}

#[test]
fn ignores_hidden_nested_and_linked_paths_and_oversized_entries() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path();
    let doc = archive(MODEL, &[(COVERS[1], &png(1))]);
    let wanted = identity(&doc).unwrap();
    for dir in [".private", "sub/deep"] {
        fs::create_dir_all(path.join(dir)).unwrap();
        fs::write(path.join(dir).join("cover.3mf"), &doc).unwrap();
    }
    fs::write(path.join(".hidden.3mf"), &doc).unwrap();
    let mut huge = png(2);
    huge.resize(MAX_PNG + 1, 0);
    fs::write(
        path.join("oversized.3mf"),
        archive(MODEL, &[(COVERS[0], &huge)]),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        symlink(path.join(".hidden.3mf"), path.join("link.3mf")).unwrap();
        symlink(path.join(".private"), path.join("link")).unwrap();
        assert_eq!(find_cover(&path.join("link"), &wanted), None);
    }
    assert_eq!(find_cover(path, &wanted), None);
}
