use crate::file_version;
use crate::metadata::{extract_metadata_as, id3v2_tag_size, RecordingMeta};
use crate::scan::is_audio_file;
use crate::wave_tags::{copy_bytes, invalid, rewrite_wave};
use id3::{frame, Tag, TagLike, Version};
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_fs::FsExt;
use tempfile::NamedTempFile;

pub(crate) static RECORDING_WRITE: Mutex<()> = Mutex::new(());

// On Windows, tempfile's persist cannot replace a recording that another handle has open, as
// the player's always is. std's rename retries with POSIX semantics, which can on NTFS.
pub(crate) fn install(candidate: NamedTempFile, target: &Path) -> io::Result<()> {
    let mut candidate = candidate.into_temp_path();
    fs::rename(&candidate, target)?;
    candidate.disable_cleanup(true);
    Ok(())
}
pub(crate) const ID3_CATALOGUE: &str = "GRAZE_CATALOGUE";

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Catalogue {
    pub tags: Vec<String>,
    pub location: Option<String>,
    pub mic: Option<String>,
    pub perspective: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recorded_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub point: Option<Point>,
}

// A recording's own point, which overrides its location's pin.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Point {
    pub latitude: f64,
    pub longitude: f64,
}

#[derive(Deserialize)]
pub(crate) struct CatalogueFields {
    pub title: Option<String>,
    pub notes: Option<String>,
    #[serde(flatten)]
    pub catalogue: Catalogue,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileStamp {
    file_version: String,
    file_size_bytes: Option<i64>,
}

#[tauri::command]
pub async fn write_catalogue_metadata(
    app: tauri::AppHandle,
    file_path: String,
    version: String,
    fields: CatalogueFields,
) -> Result<FileStamp, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let requested = Path::new(&file_path);
        if !is_audio_file(requested) {
            return Err("Expected a WAV or MP3 recording".into());
        }
        let source = requested
            .canonicalize()
            .map_err(|error| error.to_string())?;
        let scope = app.fs_scope();
        if scope.is_forbidden(&source)
            || !(scope.is_allowed(&source) || app.asset_protocol_scope().is_allowed(&source))
        {
            return Err("Recording is outside Graze's file scope".into());
        }
        let _write = RECORDING_WRITE.lock().map_err(|error| error.to_string())?;
        save_catalogue(requested, &source, &version, &fields).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn save_catalogue(
    requested: &Path,
    source: &Path,
    version: &str,
    fields: &CatalogueFields,
) -> io::Result<FileStamp> {
    if [&fields.title, &fields.notes]
        .into_iter()
        .flatten()
        .any(|value| value.contains('\0'))
    {
        return Err(invalid("Title and Notes cannot contain a null character"));
    }
    let extension = requested
        .extension()
        .and_then(|ext| ext.to_str())
        .ok_or_else(|| invalid("Recording has no file extension"))?;
    let original = File::open(source)?;
    let metadata = original.metadata()?;
    if file_version::from_metadata(&metadata).as_deref() != Some(version) {
        return Err(invalid("Recording changed before metadata could be saved"));
    }
    let mut input = BufReader::new(original);
    let parent = source
        .parent()
        .ok_or_else(|| invalid("Missing recording directory"))?;
    // The temporary suffix keeps incomplete writes out of the library watcher.
    let mut candidate = tempfile::Builder::new()
        .prefix(".graze-metadata-")
        .suffix(".tmp")
        .tempfile_in(parent)?;
    {
        let mut output = BufWriter::new(candidate.as_file_mut());
        if extension.eq_ignore_ascii_case("wav") {
            rewrite_wave(&mut input, &mut output, metadata.len(), fields)?;
        } else {
            rewrite_mp3(&mut input, &mut output, metadata.len(), fields)?;
        }
        output.flush()?;
    }

    let saved: RecordingMeta = extract_metadata_as(candidate.path(), extension).map_err(invalid)?;
    if saved.title != fields.title
        || saved.notes != fields.notes
        || saved.catalogue.as_ref() != Some(&fields.catalogue)
    {
        return Err(invalid("Edited catalogue metadata could not be verified"));
    }
    candidate
        .as_file()
        .set_permissions(metadata.permissions())?;
    candidate.as_file().sync_all()?;
    if requested.canonicalize()? != source
        || file_version::for_path(source).as_deref() != Some(version)
    {
        return Err(invalid("Recording changed during the metadata save"));
    }
    drop(input);
    install(candidate, source)?;
    let installed_metadata = fs::metadata(source)?;
    Ok(FileStamp {
        file_version: file_version::from_metadata(&installed_metadata)
            .ok_or_else(|| invalid("Could not read the saved recording version"))?,
        file_size_bytes: i64::try_from(installed_metadata.len()).ok(),
    })
}

fn rewrite_mp3(
    input: &mut (impl Read + Seek),
    output: &mut impl Write,
    length: u64,
    fields: &CatalogueFields,
) -> io::Result<()> {
    let mut header = [0; 10];
    let prefix = if length >= 10 {
        input.read_exact(&mut header)?;
        input.rewind()?;
        id3v2_tag_size(&header, length)?.unwrap_or(0)
    } else {
        0
    };
    let mut tag = if prefix == 0 {
        Tag::new()
    } else {
        Tag::read_from2(&mut *input).map_err(invalid)?
    };
    let version = match tag.version() {
        Version::Id3v22 => Version::Id3v23,
        version => version,
    };
    tag.remove_title();
    if let Some(title) = &fields.title {
        tag.set_title(title);
    }
    tag.remove_comment(Some(""), None);
    if let Some(notes) = &fields.notes {
        tag.add_frame(frame::Comment {
            lang: "eng".into(),
            description: String::new(),
            text: notes.clone(),
        });
    }
    tag.remove_extended_text(Some(ID3_CATALOGUE), None);
    tag.add_frame(frame::ExtendedText {
        description: ID3_CATALOGUE.into(),
        value: serde_json::to_string(&fields.catalogue).map_err(invalid)?,
    });
    tag.write_to(&mut *output, version).map_err(invalid)?;
    input.seek(SeekFrom::Start(prefix))?;
    copy_bytes(input, output, length - prefix)
}

pub(crate) fn read_mp3_catalogue(
    path: &Path,
) -> Option<(Catalogue, Option<String>, Option<String>)> {
    let tag = Tag::read_from_path(path).ok()?;
    let payload = tag
        .extended_texts()
        .find(|frame| frame.description == ID3_CATALOGUE)?;
    let notes = tag
        .comments()
        .find(|comment| comment.description.is_empty())
        .map(|comment| comment.text.clone());
    Some((
        serde_json::from_str(&payload.value).ok()?,
        tag.title().map(str::to_owned),
        notes,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::metadata::id3v2_prefix;
    use std::fs;

    #[test]
    fn edits_mp3_frames_and_clears_fields_without_changing_audio() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recording.mp3");
        let mut frame = [0; 417];
        frame[..4].copy_from_slice(&[0xff, 0xfb, 0x90, 0x64]);
        let audio = frame.repeat(4);
        let mut existing = Tag::new();
        existing.set_artist("Field Team");
        existing.add_frame(frame::Comment {
            lang: "eng".into(),
            description: "transcript source".into(),
            text: "Archive".into(),
        });
        let mut original = Vec::new();
        existing.write_to(&mut original, Version::Id3v23).unwrap();
        original.extend(&audio);
        fs::write(&path, original).unwrap();

        let fields = CatalogueFields {
            title: Some("L'oiseau".into()),
            notes: Some("鳥 and rain\nSecond line".into()),
            catalogue: Catalogue {
                tags: vec!["Birds".into(), "Rain".into()],
                location: Some("Gqeberha".into()),
                mic: Some("Stereo".into()),
                perspective: Some("close".into()),
                recorded_at: Some("2026-06-01T02:03:04Z".into()),
                point: Some(Point {
                    latitude: -33.958_252,
                    longitude: 25.599_769_1,
                }),
            },
        };
        for fields in [
            fields,
            CatalogueFields {
                title: None,
                notes: None,
                catalogue: Catalogue::default(),
            },
        ] {
            let version = file_version::for_path(&path).unwrap();
            let saved =
                save_catalogue(&path, &path.canonicalize().unwrap(), &version, &fields).unwrap();
            assert_eq!(Some(saved.file_version), file_version::for_path(&path));
            let meta = extract_metadata_as(&path, "mp3").unwrap();
            assert_eq!(meta.title, fields.title);
            assert_eq!(meta.notes, fields.notes);
            assert_eq!(meta.catalogue, Some(fields.catalogue));
            assert_eq!(meta.artist.as_deref(), Some("Field Team"));
            let tag = Tag::read_from_path(&path).unwrap();
            assert!(tag.comments().any(|comment| comment.text == "Archive"));
            let bytes = fs::read(&path).unwrap();
            let offset = id3v2_prefix(&mut io::Cursor::new(&bytes), bytes.len() as u64).unwrap();
            assert_eq!(&bytes[offset as usize..], audio);
        }
    }
}
