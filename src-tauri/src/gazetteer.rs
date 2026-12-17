use crate::catalogue::Point;
use crate::coordinates;
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::sync::LazyLock;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

// GeoNames cities5000, built by scripts/build-gazetteer.py. Lines are ordered by population, so
// a lower index ranks higher.
static DATA: &[u8] = include_bytes!("../resources/gazetteer.tsv.gz");
static COUNTRIES: &[u8] = include_bytes!("../resources/countries.tsv.gz");
const LIMIT: usize = 8;
const EARTH_RADIUS_KM: f64 = 6371.0;
// Past this, the nearest town may well be in another region, as for a pin out on a marsh or at sea.
const REGION_RADIUS_KM: f64 = 50.0;

static GAZETTEER: LazyLock<Gazetteer> = LazyLock::new(|| {
    let mut gazetteer = Gazetteer::parse(&decompress(DATA));
    gazetteer.countries = decompress(COUNTRIES)
        .lines()
        .filter_map(|line| {
            let mut fields = line.split('\t');
            Some(Country {
                name: fields.next()?.into(),
                continent: fields.next()?.into(),
                regions: fields.map(String::from).collect(),
            })
        })
        .collect();
    gazetteer
});

fn decompress(data: &[u8]) -> String {
    let mut text = String::new();
    GzDecoder::new(data)
        .read_to_string(&mut text)
        .expect("bundled gazetteer is valid");
    text
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Place {
    name: String,
    region: String,
    country: String,
    latitude: f64,
    longitude: f64,
}

// Empty strings rather than options, because a looked-up pin always has a country and a far
// one has no region.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Places {
    pub region: String,
    pub country: String,
    pub continent: String,
}

struct Gazetteer {
    places: Vec<Place>,
    // Each folded name and alternate with its place's index, sorted so that a name's matches and
    // prefix matches are contiguous.
    keys: Vec<(String, u32)>,
    // Unit vectors of the places, so the nearest is the largest dot product, with no trigonometry
    // per place when filling thousands of pins on upgrade.
    vectors: Vec<[f64; 3]>,
    // Sorted by name.
    countries: Vec<Country>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Country {
    name: String,
    continent: String,
    regions: Vec<String>,
}

impl Gazetteer {
    fn parse(text: &str) -> Self {
        let mut places = Vec::new();
        let mut keys = Vec::new();
        let mut vectors = Vec::new();
        for line in text.lines() {
            let fields: Vec<_> = line.split('\t').collect();
            let [name, alternates, region, country, latitude, longitude] = fields[..] else {
                continue;
            };
            let (Ok(latitude), Ok(longitude)) = (latitude.parse(), longitude.parse()) else {
                continue;
            };
            let index = places.len() as u32;
            for key in std::iter::once(name).chain(alternates.split(',')) {
                let key = fold(key);
                if !key.is_empty() {
                    keys.push((key, index));
                }
            }
            vectors.push(unit_vector(latitude, longitude));
            places.push(Place {
                name: name.into(),
                region: region.into(),
                country: country.into(),
                latitude,
                longitude,
            });
        }
        keys.sort_unstable();
        keys.dedup();
        Self {
            places,
            keys,
            vectors,
            countries: Vec::new(),
        }
    }

    fn places_at(&self, point: &Point) -> Places {
        let target = unit_vector(point.latitude, point.longitude);
        let (index, dot) = self
            .vectors
            .iter()
            .map(|vector| vector.iter().zip(target).map(|(a, b)| a * b).sum::<f64>())
            .enumerate()
            .max_by(|(_, a), (_, b)| a.total_cmp(b))
            .expect("bundled gazetteer has places");
        let place = &self.places[index];
        let distance = EARTH_RADIUS_KM * dot.clamp(-1.0, 1.0).acos();
        Places {
            region: if distance <= REGION_RADIUS_KM {
                place.region.clone()
            } else {
                String::new()
            },
            country: place.country.clone(),
            continent: self
                .country(&place.country)
                .map(|country| country.continent.clone())
                .unwrap_or_default(),
        }
    }

    fn country(&self, name: &str) -> Option<&Country> {
        self.countries
            .binary_search_by(|country| country.name.as_str().cmp(name))
            .ok()
            .map(|index| &self.countries[index])
    }

    // A correction is picked from these lists, so that a typo never becomes a place of its own.
    fn is_known(&self, places: &Places) -> bool {
        self.country(&places.country).is_some_and(|country| {
            (places.region.is_empty() || country.regions.contains(&places.region))
                && self
                    .countries
                    .iter()
                    .any(|other| other.continent == places.continent)
        })
    }

    // Exact matches win outright, so a prefix match never crowds out the place that was named.
    fn suggest(&self, query: &str) -> Vec<Place> {
        let query = fold(query);
        if query.chars().count() < 2 {
            return Vec::new();
        }
        let start = self.keys.partition_point(|(key, _)| *key < query);
        let prefixed = self.keys[start..]
            .iter()
            .take_while(|(key, _)| key.starts_with(&query));
        let exact: Vec<_> = prefixed
            .clone()
            .take_while(|(key, _)| *key == query)
            .map(|&(_, index)| index)
            .collect();
        let mut indexes = if exact.is_empty() {
            prefixed.map(|&(_, index)| index).collect()
        } else {
            exact
        };
        indexes.sort_unstable();
        indexes.dedup();
        indexes
            .into_iter()
            .take(LIMIT)
            .map(|index| self.places[index as usize].clone())
            .collect()
    }
}

pub(crate) fn places_at(point: &Point) -> Places {
    GAZETTEER.places_at(point)
}

pub(crate) fn is_known(places: &Places) -> bool {
    GAZETTEER.is_known(places)
}

#[tauri::command]
pub async fn countries() -> Result<Vec<Country>, String> {
    tauri::async_runtime::spawn_blocking(|| GAZETTEER.countries.clone())
        .await
        .map_err(|error| error.to_string())
}

fn unit_vector(latitude: f64, longitude: f64) -> [f64; 3] {
    let (latitude, longitude) = (latitude.to_radians(), longitude.to_radians());
    [
        latitude.cos() * longitude.cos(),
        latitude.cos() * longitude.sin(),
        latitude.sin(),
    ]
}

// Accents, case and punctuation are ignored, so "Sant Julia de Loria" finds "Sant Julià de Lòria".
fn fold(name: &str) -> String {
    let mut folded = String::new();
    for c in name.nfd().filter(|&c| !is_combining_mark(c)) {
        if c.is_alphanumeric() {
            folded.extend(c.to_lowercase());
        } else if !folded.is_empty() && !folded.ends_with(' ') {
            folded.push(' ');
        }
    }
    folded.truncate(folded.trim_end().len());
    folded
}

#[derive(Serialize)]
pub(crate) struct Suggestions {
    coordinates: Option<Point>,
    places: Vec<Place>,
}

#[tauri::command]
pub async fn suggest_places(name: String) -> Result<Suggestions, String> {
    if let Some(point) = coordinates::parse(&name) {
        return Ok(Suggestions {
            coordinates: Some(point),
            places: Vec::new(),
        });
    }
    // The first search decompresses and indexes the gazetteer, which is too slow for the main thread.
    let places = tauri::async_runtime::spawn_blocking(move || GAZETTEER.suggest(&name))
        .await
        .map_err(|error| error.to_string())?;
    Ok(Suggestions {
        coordinates: None,
        places,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(query: &str) -> Vec<(String, String)> {
        GAZETTEER
            .suggest(query)
            .into_iter()
            .map(|place| (place.name, place.region))
            .collect()
    }

    #[test]
    fn suggests_the_named_place() {
        let places = GAZETTEER.suggest("Gqeberha");
        assert_eq!(places.len(), 1);
        assert_eq!(
            (places[0].name.as_str(), places[0].country.as_str()),
            ("Gqeberha", "South Africa")
        );
        assert!((places[0].latitude + 33.96).abs() < 0.01);
        assert_eq!(
            names(" port   elizabeth ")[0],
            ("Gqeberha".into(), "Eastern Cape".into())
        );
        assert_eq!(names("sant julia de loria")[0].0, "Sant Julià de Lòria");
    }

    #[test]
    fn suggests_nothing_without_a_match() {
        assert!(GAZETTEER.suggest("Qxzvbrook").is_empty());
        assert!(GAZETTEER.suggest("a").is_empty());
        assert!(GAZETTEER.suggest(" - ").is_empty());
    }

    #[test]
    fn offers_ambiguous_names_largest_first() {
        let places = names("Springfield");
        assert_eq!(places.len(), LIMIT);
        assert_eq!(places[0], ("Springfield".into(), "Missouri".into()));
        assert_eq!(places[1], ("Springfield".into(), "Massachusetts".into()));
    }

    #[test]
    fn falls_back_to_prefix_matches() {
        assert_eq!(names("Gqeber")[0].0, "Gqeberha");
    }

    fn places(latitude: f64, longitude: f64) -> (String, String, String) {
        let places = places_at(&Point {
            latitude,
            longitude,
        });
        (places.region, places.country, places.continent)
    }

    #[test]
    fn finds_the_places_of_the_nearest_town() {
        assert_eq!(
            places(52.3074, 0.2905),
            ("England".into(), "United Kingdom".into(), "Europe".into())
        );
        // Across the antimeridian from Fiji's Labasa.
        assert_eq!(places(-16.43, -179.9).1, "Fiji");
    }

    #[test]
    fn knows_only_listed_places() {
        let known = |region: &str, country: &str, continent: &str| {
            is_known(&Places {
                region: region.into(),
                country: country.into(),
                continent: continent.into(),
            })
        };
        assert!(known("Wales", "United Kingdom", "Europe"));
        assert!(known("", "Russia", "Asia"));
        assert!(!known("Wales", "Ireland", "Europe"));
        assert!(!known("", "Englnad", "Europe"));
        assert!(!known("", "Ireland", "Atlantis"));
    }

    #[test]
    fn leaves_a_far_pin_without_a_region() {
        let (region, country, continent) = places(47.0, -38.0);
        assert_eq!(region, "");
        assert!(!country.is_empty());
        assert!(!continent.is_empty());
    }
}
