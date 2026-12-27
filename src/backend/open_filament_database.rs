//! Reads filament brands from Open Filament Database (MIT, see NOTICE.md).
//!
//! Only names, colors and filament weights are used. Empty-spool weights in the
//! dataset are often defaults, so they never reach the catalog.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use reqwest::{blocking::Client, redirect::Policy, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};

use super::app_metadata::CATALOG_USER_AGENT;
use super::bounded_body::read_bounded_body;
use super::database_result::{InventoryError, InventoryResult};

const BASE_URL: &str = "https://api.openfilamentdatabase.org";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
// The largest brand file was 1.7 MiB in December 2026.
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const MAX_TEXT_CHARS: usize = 120;
const DIAMETER_MM: f64 = 1.75;
const PREFERRED_WEIGHT_G: i64 = 1000;
const MAX_WEIGHT_G: f64 = 100_000.0;
// Lets the list, the preview and the insert use the same data. Failed fetches
// are not cached.
const CACHE_TTL: Duration = Duration::from_secs(5 * 60);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogBrandSummary {
    pub slug: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BrandCatalog {
    pub slug: String,
    pub name: String,
    pub version: String,
    pub colors: Vec<BrandColor>,
    /// Colors that are discontinued or do not come in 1.75 mm.
    pub left_out_count: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BrandColor {
    pub material: String,
    pub series: String,
    pub color_name: String,
    pub hex_color: Option<String>,
    pub default_weight: i64,
}

#[derive(Deserialize)]
struct SourceBrandIndex {
    brands: Vec<SourceBrandIndexEntry>,
}

#[derive(Deserialize)]
struct SourceBrandIndexEntry {
    name: String,
    slug: String,
    material_count: u32,
}

#[derive(Deserialize)]
struct SourceBrandFile {
    version: String,
    brand: SourceBrand,
    #[serde(default)]
    filaments: Vec<SourceFilament>,
    #[serde(default)]
    variants: Vec<SourceVariant>,
    #[serde(default)]
    sizes: Vec<SourceSize>,
}

#[derive(Deserialize)]
struct SourceBrand {
    name: String,
    slug: String,
}

#[derive(Deserialize)]
struct SourceFilament {
    id: String,
    name: String,
    material: String,
    #[serde(default)]
    discontinued: bool,
}

#[derive(Deserialize)]
struct SourceVariant {
    id: String,
    filament_id: String,
    name: String,
    color_hex: Option<String>,
    #[serde(default)]
    color_hexes: Vec<String>,
    #[serde(default)]
    traits: SourceTraits,
    #[serde(default)]
    discontinued: bool,
}

#[derive(Default, Deserialize)]
struct SourceTraits {
    #[serde(default)]
    gradual_color_change: bool,
}

#[derive(Deserialize)]
struct SourceSize {
    variant_id: String,
    filament_weight: f64,
    diameter: f64,
    #[serde(default)]
    discontinued: bool,
}

type Cached<T> = Option<(Instant, Arc<T>)>;

#[derive(Default)]
struct SourceCache {
    brands: Cached<Vec<CatalogBrandSummary>>,
    // Keeping one brand covers a preview followed by its insert.
    brand: Cached<BrandCatalog>,
}

struct Source {
    base_url: String,
    cache: Mutex<SourceCache>,
}

static SOURCE: OnceLock<Source> = OnceLock::new();

fn source() -> &'static Source {
    SOURCE.get_or_init(|| Source::new(BASE_URL))
}

pub fn list_catalog_brands() -> InventoryResult<Vec<CatalogBrandSummary>> {
    source().brands().map(|brands| brands.to_vec())
}

pub fn load_catalog_brand(slug: &str) -> InventoryResult<Arc<BrandCatalog>> {
    source().brand(slug)
}

impl Source {
    fn new(base_url: &str) -> Self {
        Self {
            base_url: base_url.to_string(),
            cache: Mutex::new(SourceCache::default()),
        }
    }

    fn brands(&self) -> InventoryResult<Arc<Vec<CatalogBrandSummary>>> {
        let mut cache = self
            .cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(brands) = fresh(&cache.brands) {
            return Ok(brands);
        }
        let index = self.fetch("/api/v1/brands/index.json")?;
        let brands = Arc::new(selectable_brands(index)?);
        cache.brands = Some((Instant::now(), Arc::clone(&brands)));
        Ok(brands)
    }

    fn brand(&self, slug: &str) -> InventoryResult<Arc<BrandCatalog>> {
        if !is_valid_slug(slug) || is_separately_maintained(slug) {
            return Err(InventoryError::InvalidOperation {
                code: "common.invalid_request",
                message: "The brand cannot be added from Open Filament Database.".to_string(),
            });
        }
        let mut cache = self
            .cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(brand) = fresh(&cache.brand).filter(|brand| brand.slug == slug) {
            return Ok(brand);
        }
        let file = self.fetch(&format!("/json/brands/{slug}.json"))?;
        let brand = Arc::new(brand_catalog(slug, file)?);
        cache.brand = Some((Instant::now(), Arc::clone(&brand)));
        Ok(brand)
    }

    fn fetch<T: DeserializeOwned>(&self, path: &str) -> InventoryResult<T> {
        let deadline = Instant::now() + REQUEST_TIMEOUT;
        let response = Client::builder()
            .user_agent(CATALOG_USER_AGENT)
            .timeout(REQUEST_TIMEOUT)
            .redirect(Policy::none())
            .build()
            .and_then(|client| client.get(format!("{}{path}", self.base_url)).send())
            .map_err(|error| unavailable(format!("could not be reached: {error}")))?;
        match response.status() {
            StatusCode::OK => parse(response, deadline),
            // The brand was in the list, so the list is out of date.
            StatusCode::NOT_FOUND => Err(changed()),
            status => Err(unavailable(format!("returned HTTP {}", status.as_u16()))),
        }
    }
}

fn fresh<T>(cached: &Cached<T>) -> Option<Arc<T>> {
    cached
        .as_ref()
        .filter(|(loaded_at, _)| loaded_at.elapsed() < CACHE_TTL)
        .map(|(_, value)| Arc::clone(value))
}

fn parse<T: DeserializeOwned>(reader: impl Read, deadline: Instant) -> InventoryResult<T> {
    let body = read_bounded_body(reader, MAX_RESPONSE_BYTES, deadline)
        .map_err(|error| unavailable(format!("could not be read: {error}")))?;
    if body.truncated {
        return Err(unavailable("sent more data than expected".to_string()));
    }
    serde_json::from_slice(&body.bytes)
        .map_err(|error| unavailable(format!("sent data in an unknown format: {error}")))
}

fn unavailable(reason: String) -> InventoryError {
    InventoryError::InvalidOperation {
        code: "catalog.brands.unavailable",
        message: format!("Open Filament Database {reason}"),
    }
}

pub(crate) fn changed() -> InventoryError {
    InventoryError::InvalidOperation {
        code: "catalog.brands.changed",
        message: "Open Filament Database changed after the brand was shown.".to_string(),
    }
}

fn selectable_brands(index: SourceBrandIndex) -> InventoryResult<Vec<CatalogBrandSummary>> {
    let mut brands: Vec<_> = index
        .brands
        .into_iter()
        .filter(|brand| brand.material_count > 0 && is_valid_slug(&brand.slug))
        .filter(|brand| {
            !is_separately_maintained(&brand.slug) && !is_separately_maintained(&brand.name)
        })
        .filter_map(|brand| {
            Some(CatalogBrandSummary {
                name: clean_text(&brand.name)?,
                slug: brand.slug,
            })
        })
        .collect();
    if brands.is_empty() {
        return Err(unavailable("sent no brands".to_string()));
    }
    brands.sort_by_cached_key(|brand| brand.name.to_lowercase());
    Ok(brands)
}

fn brand_catalog(slug: &str, file: SourceBrandFile) -> InventoryResult<BrandCatalog> {
    let name = clean_text(&file.brand.name)
        .filter(|name| !brand_key(name).is_empty() && !is_separately_maintained(name))
        .filter(|_| file.brand.slug == slug)
        .ok_or_else(|| unavailable("sent another brand than the one requested".to_string()))?;
    let version = clean_text(&file.version)
        .ok_or_else(|| unavailable("sent a brand without a version".to_string()))?;

    let filaments: HashMap<&str, &SourceFilament> = file
        .filaments
        .iter()
        .map(|filament| (filament.id.as_str(), filament))
        .collect();
    let mut weights: HashMap<&str, i64> = HashMap::new();
    for size in &file.sizes {
        if size.discontinued
            || (size.diameter - DIAMETER_MM).abs() > 0.01
            || !(1.0..=MAX_WEIGHT_G).contains(&size.filament_weight)
        {
            continue;
        }
        let weight = size.filament_weight.round() as i64;
        weights
            .entry(size.variant_id.as_str())
            .and_modify(|current| *current = closest_to_preferred_weight(*current, weight))
            .or_insert(weight);
    }

    let colors: Vec<BrandColor> = file
        .variants
        .iter()
        .filter_map(|variant| {
            let filament = filaments.get(variant.filament_id.as_str())?;
            if variant.discontinued || filament.discontinued {
                return None;
            }
            Some(BrandColor {
                material: clean_text(&filament.material)?,
                series: clean_text(&filament.name)?,
                color_name: clean_text(&variant.name)?,
                hex_color: swatch(variant),
                default_weight: *weights.get(variant.id.as_str())?,
            })
        })
        .collect();
    Ok(BrandCatalog {
        slug: slug.to_string(),
        name,
        version,
        left_out_count: file.variants.len() - colors.len(),
        colors,
    })
}

fn closest_to_preferred_weight(left: i64, right: i64) -> i64 {
    let distance = |weight: i64| ((weight - PREFERRED_WEIGHT_G).abs(), weight);
    if distance(right) < distance(left) {
        right
    } else {
        left
    }
}

fn swatch(variant: &SourceVariant) -> Option<String> {
    let mut seen = HashSet::new();
    let colors: Vec<String> = variant
        .color_hexes
        .iter()
        .filter_map(|color| solid_color(color))
        .filter(|color| seen.insert(color.clone()))
        .collect();
    if colors.len() < 2 {
        return variant.color_hex.as_deref().and_then(solid_color);
    }
    let kind = if variant.traits.gradual_color_change {
        "gradient"
    } else {
        "multi"
    };
    Some(format!("{kind}({})", colors.join(",")))
}

fn solid_color(value: &str) -> Option<String> {
    let digits = value.trim().strip_prefix('#')?;
    (digits.len() == 6 && digits.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| format!("#{}", digits.to_ascii_uppercase()))
}

fn clean_text(value: &str) -> Option<String> {
    let text = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let usable = !text.is_empty()
        && text.chars().count() <= MAX_TEXT_CHARS
        && !text.chars().any(char::is_control);
    usable.then_some(text)
}

fn is_valid_slug(slug: &str) -> bool {
    (1..=80).contains(&slug.len())
        && slug
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

/// Bambu and eSUN rows have their own catalog sources and must stay untouched.
fn is_separately_maintained(brand: &str) -> bool {
    let key = brand_key(brand);
    key.starts_with("bambu") || key.starts_with("esun")
}

/// Treats "Prima Select" and "PrimaSelect" as the same brand.
pub(crate) fn brand_key(brand: &str) -> String {
    brand
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

#[cfg(test)]
#[path = "open_filament_database_tests.rs"]
mod tests;
