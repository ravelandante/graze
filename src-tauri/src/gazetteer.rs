use crate::catalogue::Point;
use crate::coordinates;
use flate2::read::GzDecoder;
use serde::Serialize;
use std::io::Read;
use std::sync::LazyLock;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

// GeoNames cities5000, built by scripts/build-gazetteer.py. Lines are ordered by population, so
// a lower index ranks higher.
static DATA: &[u8] = include_bytes!("../resources/gazetteer.tsv.gz");
const LIMIT: usize = 8;

static GAZETTEER: LazyLock<Gazetteer> = LazyLock::new(|| {
    let mut text = String::new();
    GzDecoder::new(DATA)
        .read_to_string(&mut text)
        .expect("bundled gazetteer is valid");
    Gazetteer::parse(&text)
});

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Place {
    name: String,
    region: String,
    country: String,
    latitude: f64,
    longitude: f64,
}

struct Gazetteer {
    places: Vec<Place>,
    // Each folded name and alternate with its place's index, sorted so that a name's matches and
    // prefix matches are contiguous.
    keys: Vec<(String, u32)>,
}

impl Gazetteer {
    fn parse(text: &str) -> Self {
        let mut places = Vec::new();
        let mut keys = Vec::new();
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
        Self { places, keys }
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
}
