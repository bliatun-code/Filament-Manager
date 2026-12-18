use crate::bambu_studio_filament_profiles::StudioFilamentProfile;

fn words(value: &str) -> impl Iterator<Item = &str> {
    value
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
}

// Inventory often stores just "PETG" in material and the grade in a product
// name such as "PETG-CF". Keep polymer tokens whole (PP, PPA and PPS differ).
fn base_polymer(token: &str) -> Option<&str> {
    match token {
        "PLA" | "ABS" | "ASA" | "PET" | "PETG" | "PCTG" | "PC" | "PA" | "PPA" | "PP" | "PE"
        | "PPS" | "TPU" | "EVA" | "PHA" | "BVOH" | "HIPS" | "PVA" => Some(token),
        "PA6" | "PA12" | "PA612" | "PA66" => Some("PA"),
        _ => None,
    }
}

// Some product labels omit the hyphen, e.g. PETGCF10 or PA12GF.
fn fused_composite(token: &str) -> Option<(&str, &str)> {
    let grade = token.trim_end_matches(|c: char| c.is_ascii_digit());
    ["CF", "GF"].into_iter().find_map(|fiber| {
        let base = base_polymer(grade.strip_suffix(fiber)?)?;
        Some((base, fiber))
    })
}

fn polymer(token: &str) -> Option<&str> {
    base_polymer(token).or_else(|| fused_composite(token).map(|(base, _)| base))
}

fn has_fiber(terms: &[&str], code: &str, full_name: &str) -> bool {
    terms.iter().any(|word| {
        word.strip_prefix(code)
            .is_some_and(|suffix| suffix.bytes().all(|ch| ch.is_ascii_digit()))
            || fused_composite(word).is_some_and(|(_, fiber)| fiber == code)
    }) || terms
        .windows(2)
        .any(|pair| pair[0] == full_name && matches!(pair[1], "FIBER" | "FIBRE"))
}

// With an unknown user preset only the reported polymer is certain. Do not
// guess a specialty grade or treat a composite as its unfilled base.
pub(super) fn plain_material_matches(reported: &str, material: &str, product: &str) -> bool {
    let reported = reported.to_ascii_uppercase();
    let Some(base) = base_polymer(&reported) else {
        return false;
    };
    let material = material.to_ascii_uppercase();
    if words(&material).next().and_then(polymer) != Some(base) {
        return false;
    }
    let text = format!("{material} {}", product.to_ascii_uppercase());
    let terms: Vec<_> = words(&text).collect();
    terms
        .iter()
        .filter_map(|word| polymer(word))
        .all(|p| p == base)
        && !has_fiber(&terms, "CF", "CARBON")
        && !has_fiber(&terms, "GF", "GLASS")
}

pub(super) fn inventory_matches(
    profile: &StudioFilamentProfile,
    material: &str,
    filament_name: &str,
) -> bool {
    let profile_material = profile.material.to_ascii_uppercase();
    let Some(base) = words(&profile_material).next().and_then(polymer) else {
        return false;
    };
    let material = material.to_ascii_uppercase();
    if words(&material).next().and_then(polymer) != Some(base) {
        return false;
    }
    let product = format!("{material} {}", filament_name.to_ascii_uppercase());
    let terms: Vec<_> = words(&product).collect();
    if terms.iter().filter_map(|w| polymer(w)).any(|p| p != base) {
        return false;
    }
    let profile_terms: Vec<_> = words(&profile_material).collect();
    if has_fiber(&terms, "CF", "CARBON") != profile_terms.contains(&"CF")
        || has_fiber(&terms, "GF", "GLASS") != profile_terms.contains(&"GF")
    {
        return false;
    }

    let profile_name = profile.name.to_ascii_uppercase();
    match base {
        "PLA" => {
            let fast = terms.contains(&"HS") || terms.windows(2).any(|p| p == ["HIGH", "SPEED"]);
            fast == profile_name.contains("HIGH SPEED")
                && (!profile_name.ends_with(" SILK") || terms.contains(&"SILK"))
        }
        "PETG" => {
            let high_flow =
                terms.contains(&"HF") || terms.windows(2).any(|p| p == ["HIGH", "FLOW"]);
            if profile_name.ends_with(" HF") {
                // PETG+HS is eligible with either Generic PETG preset.
                high_flow
                    || terms
                        .windows(2)
                        .any(|p| p == ["PETG", "HS"] || p == ["HIGH", "SPEED"])
            } else {
                !high_flow
            }
        }
        "TPU" => {
            let wide = product.contains("2.85") || product.contains("2,85");
            let ams = terms.contains(&"AMS");
            let negated = terms.iter().any(|w| matches!(*w, "NOT" | "NON" | "NO"));
            wide == profile_name.contains("2.85")
                && ams == profile_terms.contains(&"AMS")
                && !(ams && negated)
        }
        _ => true,
    }
}

pub(super) fn tray_matches(profile: &StudioFilamentProfile, material: &str) -> bool {
    let profile_base = words(&profile.material).next();
    // A tray can report a base polymer for a more precise preset. An explicit
    // tray grade, when present, must agree with the preset.
    profile_base.is_some_and(|base| material.trim().eq_ignore_ascii_case(base))
        || inventory_matches(profile, material, "")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bambu_studio_filament_profiles::resolve;

    #[test]
    fn distinguishes_engineering_polymers_and_reinforcement_in_either_field() {
        for (id, material, product, expected) in [
            ("GFG99", "PETG", "PETG-Matte", true),
            ("GFG99", "PETG", "PETG-CF", false),
            ("GFG99", "PETG", "PETGCF10", false),
            ("GFG98", "PETGCF10", "PETGCF", true),
            ("GFB99", "ABS", "ABS-GF", false),
            ("GFG98", "PETG CF", "Carbon", true),
            ("GFG98", "PETG", "PETG Carbon Fibre", true),
            ("GFG98", "PETG", "PETG-GF", false),
            ("GFP96", "PPA", "PPA-CF", false),
            ("GFP96", "PP", "PPA-CF", false),
            ("GFN96", "PPA", "PPA-GF15", true),
            ("GFN98", "PA6", "PA6-CF20", true),
            ("GFC99", "PCTG", "PCTG", false),
            ("GFL99", "PLA", "PLA-Marble", true),
        ] {
            assert_eq!(
                inventory_matches(&resolve(id).unwrap(), material, product),
                expected,
                "{id} {material} {product}"
            );
        }
    }

    #[test]
    fn requires_evidence_for_specialty_profiles() {
        for (id, material, product, expected) in [
            ("GFG96", "PETG", "PETG HF", true),
            ("GFG96", "PETG", "eSUN PETG+HS", true),
            ("GFG96", "PETG+HS", "Red", true),
            ("GFG96", "PETG", "High Speed PETG", true),
            ("GFG96", "PETG", "PETG+HS-CF", false),
            ("GFG96", "PLA", "PLA+HS", false),
            ("GFG99", "PETG", "eSUN PETG+HS", true),
            ("GFG96", "PETG", "PETG", false),
            ("GFG99", "PETG", "PETG HF", false),
            ("GFL95", "PLA", "PLA+HS", true),
            ("GFL95", "PLA", "PLA+", false),
            ("GFU97", "TPU", "TPU 2.85mm", true),
            ("GFU97", "TPU", "TPU 95A", false),
            ("GFU98", "TPU", "TPU for AMS", true),
            ("GFU98", "TPU", "TPU not for AMS", false),
            ("GFU99", "TPU", "TPU for AMS", false),
            ("GFU99", "TPU", "TPU 2.85mm", false),
        ] {
            assert_eq!(
                inventory_matches(&resolve(id).unwrap(), material, product),
                expected,
                "{id} {material} {product}"
            );
        }
        let cf = resolve("GFG98").unwrap();
        assert!(tray_matches(&cf, "PETG"));
        assert!(tray_matches(&cf, "PETG-CF"));
        assert!(!tray_matches(&cf, "PETG-GF"));
        assert!(!tray_matches(&resolve("GFG99").unwrap(), "PETG-CF"));
    }

    #[test]
    fn recognizes_the_material_and_grade_of_every_bundled_generic_profile() {
        let generic: Vec<_> = crate::bambu_studio_filament_profiles::bundled_profiles()
            .filter(|p| p.vendor == "Generic")
            .collect();
        assert_eq!(generic.len(), 30);
        for profile in generic {
            let name = profile.name.strip_prefix("Generic ").unwrap();
            assert!(
                inventory_matches(profile, &profile.material, name),
                "{name}"
            );
            assert!(tray_matches(profile, &profile.material), "{name}");
        }
    }
}
