//! Adds colors from another brand without changing any existing catalog row.

use std::collections::{BTreeMap, HashSet};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use super::database_catalog_queries::CATALOG_LIST_MAX_ROWS;
use super::database_core::FilamentDatabase;
use super::database_ids::new_id;
use super::database_result::{InventoryError, InventoryResult};
use super::open_filament_database::{brand_key, changed, BrandCatalog, BrandColor};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogBrandPreview {
    pub slug: String,
    pub name: String,
    /// The insert must name the version that was shown.
    pub version: String,
    pub new_count: usize,
    pub existing_count: usize,
    pub left_out_count: usize,
    pub catalog_limit: i64,
    pub exceeds_catalog_limit: bool,
    pub series: Vec<CatalogBrandSeries>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogBrandSeries {
    pub material: String,
    pub filament_name: String,
    pub colors: Vec<CatalogBrandColor>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogBrandColor {
    pub color_name: String,
    pub hex_color: Option<String>,
    pub default_weight: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogBrandAddResult {
    pub slug: String,
    pub name: String,
    pub added_count: usize,
}

impl FilamentDatabase {
    pub fn preview_catalog_brand(
        &self,
        brand: &BrandCatalog,
    ) -> InventoryResult<CatalogBrandPreview> {
        preview(self.connection(), brand)
    }

    pub fn add_catalog_brand(
        &self,
        brand: &BrandCatalog,
        previewed_version: &str,
    ) -> InventoryResult<CatalogBrandAddResult> {
        if brand.version != previewed_version {
            return Err(changed());
        }
        self.with_inventory_transaction(|conn| add(conn, brand))
    }
}

/// The colors a library is missing. The preview and the insert share this, so
/// the insert cannot add anything the preview would not have shown.
struct BrandPlan<'a> {
    vendor: String,
    missing: Vec<(String, &'a BrandColor)>,
    existing_count: usize,
    exceeds_catalog_limit: bool,
}

fn plan<'a>(conn: &Connection, brand: &'a BrandCatalog) -> InventoryResult<BrandPlan<'a>> {
    let vendor_key = brand_key(&brand.name);
    let mut names = HashSet::new();
    let mut brand_colors = HashSet::new();
    let mut spellings: BTreeMap<String, usize> = BTreeMap::new();
    let mut row_count = 0;

    let mut statement = conn.prepare(
        "SELECT trim(material), trim(filament_name), trim(color_name), trim(vendor)
         FROM filament_master_list",
    )?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let (material, filament_name, color_name, vendor): (String, String, String, String) =
            (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?);
        row_count += 1;
        if brand_key(&vendor) == vendor_key {
            brand_colors.insert(color_key(
                &vendor_key,
                &material,
                &filament_name,
                &color_name,
            ));
            *spellings.entry(vendor).or_default() += 1;
        }
        names.insert(name_key(&material, &filament_name, &color_name));
    }

    // Keep the spelling the library already uses, so the brand is not split.
    let vendor = spellings
        .into_iter()
        .max_by_key(|(_, count)| *count)
        .map_or_else(|| brand.name.clone(), |(spelling, _)| spelling);
    let mut missing = Vec::new();
    let mut existing_count = 0;
    for color in &brand.colors {
        // Material, name and color identify a row without the brand, and many
        // brands sell a black "PLA Basic". The name must therefore include it.
        let filament_name = if without_brand(&color.series, &vendor_key).is_some() {
            color.series.clone()
        } else {
            format!("{vendor} {}", color.series)
        };
        let known = brand_colors.contains(&color_key(
            &vendor_key,
            &color.material,
            &color.series,
            &color.color_name,
        ));
        if known || !names.insert(name_key(&color.material, &filament_name, &color.color_name)) {
            existing_count += 1;
        } else {
            missing.push((filament_name, color));
        }
    }
    missing.sort_by_cached_key(|(filament_name, color)| {
        name_key(&color.material, filament_name, &color.color_name)
    });

    Ok(BrandPlan {
        vendor,
        exceeds_catalog_limit: !missing.is_empty()
            && row_count + missing.len() as i64 > CATALOG_LIST_MAX_ROWS,
        missing,
        existing_count,
    })
}

fn preview(conn: &Connection, brand: &BrandCatalog) -> InventoryResult<CatalogBrandPreview> {
    let plan = plan(conn, brand)?;
    let new_count = plan.missing.len();
    let mut series: Vec<CatalogBrandSeries> = Vec::new();
    for (filament_name, color) in plan.missing {
        let entry = CatalogBrandColor {
            color_name: color.color_name.clone(),
            hex_color: color.hex_color.clone(),
            default_weight: color.default_weight,
        };
        match series.last_mut() {
            Some(last)
                if last.material == color.material && last.filament_name == filament_name =>
            {
                last.colors.push(entry);
            }
            _ => series.push(CatalogBrandSeries {
                material: color.material.clone(),
                filament_name,
                colors: vec![entry],
            }),
        }
    }
    Ok(CatalogBrandPreview {
        slug: brand.slug.clone(),
        name: plan.vendor,
        version: brand.version.clone(),
        new_count,
        existing_count: plan.existing_count,
        left_out_count: brand.left_out_count,
        catalog_limit: CATALOG_LIST_MAX_ROWS,
        exceeds_catalog_limit: plan.exceeds_catalog_limit,
        series,
    })
}

fn add(conn: &Connection, brand: &BrandCatalog) -> InventoryResult<CatalogBrandAddResult> {
    let plan = plan(conn, brand)?;
    if plan.exceeds_catalog_limit {
        return Err(InventoryError::InvalidOperation {
            code: "catalog.brands.catalog_full",
            message: format!(
                "Adding {} colors would take the catalog past {CATALOG_LIST_MAX_ROWS} rows.",
                plan.missing.len()
            ),
        });
    }
    let mut insert = conn.prepare(
        "INSERT INTO filament_master_list (
            id, material, filament_name, color_name, hex_color, default_weight,
            vendor, catalog_source, catalog_user_edited, last_seen_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'scraped', 0, datetime('now'))",
    )?;
    for (filament_name, color) in &plan.missing {
        insert.execute(params![
            new_id(),
            color.material,
            filament_name,
            color.color_name,
            color.hex_color,
            color.default_weight,
            plan.vendor,
        ])?;
    }
    Ok(CatalogBrandAddResult {
        slug: brand.slug.clone(),
        name: plan.vendor,
        added_count: plan.missing.len(),
    })
}

fn name_key(material: &str, filament_name: &str, color_name: &str) -> [String; 3] {
    [material, filament_name, color_name].map(str::to_lowercase)
}

/// Finds a color the library has under a slightly different name.
fn color_key(
    vendor_key: &str,
    material: &str,
    filament_name: &str,
    color_name: &str,
) -> [String; 3] {
    let series = without_brand(filament_name, vendor_key)
        .filter(|rest| !rest.is_empty())
        .unwrap_or_else(|| compact(filament_name));
    [
        compact(material),
        series,
        compact(color_name).replace("gray", "grey"),
    ]
}

/// The compact rest of a series name that starts with the brand, or `None`.
/// Spaces and punctuation in the brand do not matter, but it must be a whole
/// word: "Additive PLA" does not start with the brand "Add".
fn without_brand(filament_name: &str, vendor_key: &str) -> Option<String> {
    let name = filament_name.to_lowercase();
    let mut rest = name.chars();
    for expected in vendor_key.chars() {
        let next = rest.by_ref().find(|character| character.is_alphanumeric());
        if next != Some(expected) {
            return None;
        }
    }
    let rest = rest.as_str();
    (!rest.starts_with(char::is_alphanumeric)).then(|| compact(rest))
}

/// Keeps characters such as the plus in "PLA+", which name another product.
fn compact(value: &str) -> String {
    value
        .to_lowercase()
        .chars()
        .filter(|character| !character.is_whitespace() && !matches!(character, '-' | '_'))
        .collect()
}

#[cfg(test)]
#[path = "database_catalog_brands_tests.rs"]
mod tests;
