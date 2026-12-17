use crate::{
    database::library_pool,
    library::{is_plain_folder, path_key},
    scan::is_library_path,
};
use chrono::{NaiveDate, NaiveTime};
use sqlx::{Row, SqlitePool};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use tauri_plugin_sql::DbInstances;

pub(crate) mod moves;

// A recording without its own point takes its location pin's places.
const RECORDING_NAMES: &str =
    "r.file_name, COALESCE(r.original_file_name, r.file_name) AS original_file_name,
     r.recorded_at, r.title, r.location, r.originator, r.mic,
     CASE WHEN r.latitude IS NOT NULL THEN r.region
       ELSE (SELECT region FROM locations WHERE name = r.location) END AS region,
     CASE WHEN r.latitude IS NOT NULL THEN r.country
       ELSE (SELECT country FROM locations WHERE name = r.location) END AS country";

#[derive(Clone, Copy)]
enum Token {
    Year,
    Month,
    Date,
    Time,
    Title,
    Location,
    Region,
    Country,
    Device,
    Mic,
    Original,
}

enum Part<'a> {
    Literal(&'a str),
    Token(Token),
}

struct Template<'a>(Vec<Vec<Part<'a>>>);

#[derive(Clone, Copy)]
struct RecordingName<'a> {
    file_name: &'a str,
    original_file_name: &'a str,
    recorded_at: Option<&'a str>,
    title: Option<&'a str>,
    location: Option<&'a str>,
    region: Option<&'a str>,
    country: Option<&'a str>,
    device: Option<&'a str>,
    mic: Option<&'a str>,
}

impl<'a> RecordingName<'a> {
    fn from_row(row: &'a sqlx::sqlite::SqliteRow) -> Self {
        Self {
            file_name: row.get("file_name"),
            original_file_name: row.get("original_file_name"),
            recorded_at: row.get("recorded_at"),
            title: row.get("title"),
            location: row.get("location"),
            region: row.get("region"),
            country: row.get("country"),
            device: row.get("originator"),
            mic: row.get("mic"),
        }
    }
}

impl<'a> Template<'a> {
    fn parse(template: &'a str) -> Result<Self, String> {
        let mut components = Vec::new();
        for mut component in template.trim().split('/') {
            if matches!(component.trim(), "" | "." | "..") {
                return Err("Enter a relative path with a name in each part.".into());
            }
            let mut parts = Vec::new();
            loop {
                let (literal, token) = component
                    .split_once('{')
                    .map_or((component, None), |(literal, token)| (literal, Some(token)));
                if literal.contains('}') {
                    return Err("Unexpected closing brace in the path template.".into());
                }
                parts.push(Part::Literal(literal));
                let Some(token) = token else {
                    break;
                };
                let Some((name, rest)) = token.split_once('}') else {
                    return Err("Close each token with a closing brace.".into());
                };
                parts.push(Part::Token(match name {
                    "year" => Token::Year,
                    "month" => Token::Month,
                    "date" => Token::Date,
                    "time" => Token::Time,
                    "title" => Token::Title,
                    "location" => Token::Location,
                    "region" => Token::Region,
                    "country" => Token::Country,
                    "device" => Token::Device,
                    "mic" => Token::Mic,
                    "original" => Token::Original,
                    _ => return Err(format!("Unknown path token {{{name}}}.")),
                }));
                component = rest;
            }
            components.push(parts);
        }
        Ok(Self(components))
    }

    fn render(&self, recording: RecordingName<'_>) -> PathBuf {
        let date = recording
            .recorded_at
            .and_then(|value| value.split('T').next())
            .filter(|date| NaiveDate::parse_from_str(date, "%Y-%m-%d").is_ok())
            .unwrap_or("");
        let time = recording
            .recorded_at
            .and_then(|value| value.split_once('T'))
            .and_then(|(_, time)| time.get(..5))
            .filter(|time| NaiveTime::parse_from_str(time, "%H:%M").is_ok())
            .map(|time| time.replace(':', "-"))
            .unwrap_or_default();
        let original = Path::new(recording.original_file_name)
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or(recording.original_file_name);
        let title = recording.title.unwrap_or("").trim();
        let value = |token| match token {
            Token::Year => date.get(..4).unwrap_or(""),
            Token::Month => date.get(5..7).unwrap_or(""),
            Token::Date => date,
            Token::Time => &time,
            Token::Title => title,
            Token::Location => recording.location.unwrap_or("").trim(),
            Token::Region => recording.region.unwrap_or(""),
            Token::Country => recording.country.unwrap_or(""),
            Token::Device => recording.device.unwrap_or("").trim(),
            Token::Mic => recording.mic.unwrap_or("").trim(),
            Token::Original => original,
        };

        let (file, folders) = self.0.split_last().unwrap();
        let mut path: PathBuf = folders
            .iter()
            .map(|parts| render_component(parts, value))
            .filter(|part| !part.is_empty())
            .collect();
        let name = if title.is_empty() {
            String::new()
        } else {
            render_component(file, value)
        };
        let mut name = if name.is_empty() {
            let fallback = safe_component(original);
            if fallback.is_empty() {
                "_".to_owned()
            } else {
                fallback
            }
        } else {
            name
        };
        if let Some(extension) = Path::new(recording.file_name).extension() {
            name.push('.');
            name.push_str(&extension.to_string_lossy());
        }
        path.push(name);
        path
    }
}

fn is_separator(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, '-' | '–' | '—' | '_' | '.' | ',' | '+')
}

fn render_component<'a>(parts: &[Part<'_>], token_value: impl Fn(Token) -> &'a str) -> String {
    let mut rendered = String::new();
    let mut literal = "";
    let mut skipped_token = false;
    for part in parts {
        match *part {
            Part::Literal(text) => {
                literal = if rendered.is_empty() && skipped_token {
                    text.trim_start_matches(is_separator)
                } else {
                    text
                };
            }
            Part::Token(token) => {
                let value = token_value(token);
                skipped_token = value.is_empty();
                if skipped_token {
                    rendered.push_str(literal.trim_end_matches(is_separator));
                } else {
                    rendered.push_str(literal);
                    rendered.push_str(value);
                }
                literal = "";
            }
        }
    }
    if !skipped_token || !literal.chars().all(is_separator) {
        rendered.push_str(literal);
    }
    safe_component(&rendered)
}

fn safe_component(value: &str) -> String {
    let mut cleaned: String = value
        .trim()
        .trim_end_matches(['.', ' '])
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let base = cleaned
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    if matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|prefix| {
            base.strip_prefix(prefix).is_some_and(|number| {
                matches!(
                    number,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        })
    {
        cleaned.insert(0, '_');
    }
    cleaned
}

fn available_path(
    root: &Path,
    relative: &Path,
    source: &Path,
    reserved: impl Fn(&Path) -> bool,
) -> Result<PathBuf, String> {
    let mut folder = root.to_owned();
    let mut parent_exists = true;
    for part in relative.parent().unwrap() {
        folder.push(part);
        match fs::symlink_metadata(&folder) {
            Ok(entry) if is_plain_folder(&entry) => {}
            Ok(_) => return Err(format!("{} is not a regular folder.", folder.display())),
            Err(error) if error.kind() == ErrorKind::NotFound => {
                parent_exists = false;
                break;
            }
            Err(error) => return Err(error.to_string()),
        }
    }
    let stem = relative.file_stem().unwrap().to_string_lossy();
    let extension = relative.extension();
    let mut candidate = relative.to_owned();
    for suffix in 2.. {
        let full_path = root.join(&candidate);
        if full_path == source {
            return Ok(candidate);
        }
        if !reserved(&full_path) {
            if !parent_exists {
                return Ok(candidate);
            }
            match fs::symlink_metadata(&full_path) {
                Ok(entry)
                    if entry.is_file()
                        && is_spelling_change(source, &full_path)
                            .map_err(|error| error.to_string())? =>
                {
                    return Ok(candidate);
                }
                Ok(_) => {}
                Err(error) if error.kind() == ErrorKind::NotFound => return Ok(candidate),
                Err(error) => return Err(error.to_string()),
            }
        }
        candidate.set_file_name(format!("{stem} ({suffix})"));
        if let Some(extension) = extension {
            let mut name = candidate.file_name().unwrap().to_owned();
            name.push(".");
            name.push(extension);
            candidate.set_file_name(name);
        }
    }
    unreachable!()
}

fn is_spelling_change(source: &Path, destination: &Path) -> std::io::Result<bool> {
    if source.parent() != destination.parent() || path_key(source) != path_key(destination) {
        return Ok(false);
    }
    let mut found_source = false;
    for entry in fs::read_dir(destination.parent().unwrap())? {
        let name = entry?.file_name();
        if Some(name.as_os_str()) == destination.file_name() {
            return Ok(false);
        }
        found_source |= Some(name.as_os_str()) == source.file_name();
    }
    // A case-insensitive volume can resolve the destination even before its spelling changes.
    Ok(found_source)
}

#[tauri::command]
pub async fn preview_organise_template(
    instances: tauri::State<'_, DbInstances>,
    template: String,
    recording_id: Option<i64>,
) -> Result<Option<String>, String> {
    let Some(id) = recording_id else {
        Template::parse(&template)?;
        return Ok(None);
    };
    let pool = library_pool(&instances).await?;
    template_example(&pool, template, id).await
}

pub(crate) async fn template_example(
    pool: &SqlitePool,
    template: String,
    id: i64,
) -> Result<Option<String>, String> {
    let row = sqlx::query(&format!(
        "SELECT f.path AS root, r.file_path, r.presence, {RECORDING_NAMES}
         FROM recordings r JOIN library_folders f ON f.id = r.library_folder_id
         WHERE r.id = ?",
    ))
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let template = Template::parse(&template)?;
        let Some(row) = row else {
            return Ok(None);
        };
        let root: String = row.get("root");
        let source: &str = row.get("file_path");
        let presence: &str = row.get("presence");
        let relative = template.render(RecordingName::from_row(&row));
        let root_path = Path::new(&root);
        if !is_library_path(&relative) {
            return Err("That path is reserved by Graze.".into());
        }
        let example = if presence == "present" {
            available_path(root_path, &relative, Path::new(source), |_| false)?
        } else {
            relative
        };
        Ok(Some(example.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEFAULT: &str = "{year}/{date} {location} – {title}";

    fn recording() -> RecordingName<'static> {
        RecordingName {
            file_name: "renamed.WAV",
            original_file_name: "DR-05.001.WAV",
            recorded_at: Some("2026-06-01T02:03:04Z"),
            title: Some("Waves"),
            location: Some("Coast"),
            region: Some("Eastern Cape"),
            country: Some("South Africa"),
            device: Some("Tascam"),
            mic: Some("XY"),
        }
    }

    fn render(template: &str, recording: RecordingName<'_>) -> PathBuf {
        Template::parse(template).unwrap().render(recording)
    }

    #[test]
    fn renders_all_tokens_and_preserves_the_file_extension() {
        assert_eq!(
            render(
                "{country}/{region}/{year}/{month}/{date} {time} {location} – {title} ({device} {mic}) {original}",
                recording()
            ),
            Path::new("South Africa/Eastern Cape/2026/06/2026-06-01 02-03 Coast – Waves (Tascam XY) DR-05.001.WAV")
        );
    }

    #[test]
    fn collapses_empty_tokens_and_folders() {
        let mut example = recording();
        example.location = None;
        example.region = Some("");
        example.mic = Some(" ");
        assert_eq!(
            render(
                "{year}/{mic}/{region}/{date} {location} – {title}_{mic}",
                example
            ),
            Path::new("2026/2026-06-01 – Waves.WAV")
        );
        assert_eq!(
            render(
                "{date} {time} {title}",
                RecordingName {
                    recorded_at: Some("2026-06-01"),
                    ..recording()
                }
            ),
            Path::new("2026-06-01 Waves.WAV")
        );
        assert_eq!(
            render(
                DEFAULT,
                RecordingName {
                    recorded_at: None,
                    location: None,
                    ..recording()
                }
            ),
            Path::new("Waves.WAV")
        );
    }

    #[test]
    fn uses_the_original_stem_when_untitled_or_the_file_template_is_empty() {
        assert_eq!(
            render(
                DEFAULT,
                RecordingName {
                    title: Some(" "),
                    ..recording()
                }
            ),
            Path::new("2026/DR-05.001.WAV")
        );
        assert_eq!(
            render(
                "{mic}",
                RecordingName {
                    mic: None,
                    ..recording()
                }
            ),
            Path::new("DR-05.001.WAV")
        );
    }

    #[test]
    fn sanitises_metadata_and_rejects_invalid_template_syntax() {
        assert_eq!(
            render(
                "{location}/{title}",
                RecordingName {
                    location: Some("COM1"),
                    title: Some("Rain/sea: <high>? \\|*\u{0000}. "),
                    ..recording()
                }
            ),
            Path::new("_COM1/Rain_sea_ _high__ ____.WAV")
        );
        assert_eq!(
            render(
                "{location}/{title}",
                RecordingName {
                    location: Some(".."),
                    ..recording()
                }
            ),
            Path::new("Waves.WAV")
        );
        for invalid in [
            "",
            "/take",
            "../take",
            "folder//take",
            "{unknown}",
            "{title",
            "title}",
        ] {
            assert!(Template::parse(invalid).is_err(), "{invalid}");
        }
    }

    #[test]
    fn picks_the_first_available_suffix_before_the_extension() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("2026").join("Waves (3).WAV");
        fs::create_dir(root.path().join("2026")).unwrap();
        for name in ["Waves.WAV", "Waves (2).WAV", "Waves (3).WAV"] {
            fs::write(root.path().join("2026").join(name), []).unwrap();
        }
        let relative = Path::new("2026/Waves.WAV");
        assert_eq!(
            available_path(root.path(), relative, Path::new("elsewhere"), |_| false).unwrap(),
            Path::new("2026/Waves (4).WAV")
        );
        assert_eq!(
            available_path(root.path(), relative, &source, |_| false).unwrap(),
            Path::new("2026/Waves (3).WAV")
        );
    }
}
