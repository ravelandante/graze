use crate::audio_export::staged_export;
use crate::file_version;
use crate::library::move_to_trash;
use crate::metadata::{extract_metadata_as, id3v2_prefix, RecordingMeta};
use crate::scan::{is_in_library, ORIGINAL_STAGING_PREFIX};
use crate::wave_tags::{copy_bytes, copy_chunk, invalid, read_chunk, write_size, Chunk, WAVE_SAVE};
use std::fs::{self, File, FileTimes};
use std::io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Component, Path};
use tauri::Manager;
use tauri_plugin_fs::FsExt;
use tempfile::TempPath;

#[tauri::command]
pub async fn commit_trim(
    app: tauri::AppHandle,
    file_path: String,
    token: String,
    version: String,
    start_frame: u64,
    frames: u64,
    originals_root: Option<String>,
) -> Result<RecordingMeta, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let requested = Path::new(&file_path);
        let staged = staged_export(requested, &token).map_err(|error| error.to_string())?;
        let source = requested
            .canonicalize()
            .map_err(|error| error.to_string())?;
        let fs_scope = app.fs_scope();
        let in_scope = |path: &Path| {
            !fs_scope.is_forbidden(path)
                && (fs_scope.is_allowed(path) || app.asset_protocol_scope().is_allowed(path))
        };
        if !in_scope(&source) {
            return Err("Recording is outside Graze's file scope".into());
        }
        let archive = originals_root
            .map(|root| {
                if requested
                    .components()
                    .any(|part| part == Component::ParentDir)
                    || !is_in_library(requested, std::slice::from_ref(&root))
                {
                    return Err("Recording is outside its library folder".to_owned());
                }
                let archive = Path::new(&root)
                    .canonicalize()
                    .map_err(|error| error.to_string())?
                    .join("Originals");
                if !in_scope(&archive) {
                    return Err("Originals folder is outside Graze's file scope".to_owned());
                }
                Ok(archive)
            })
            .transpose()?;
        let _save = WAVE_SAVE.lock().map_err(|error| error.to_string())?;
        replace_recording(
            requested,
            &source,
            staged.as_ref(),
            &version,
            start_frame,
            frames,
            archive.as_deref(),
        )
        .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn replace_recording(
    requested: &Path,
    source: &Path,
    staged: &Path,
    version: &str,
    start_frame: u64,
    frames: u64,
    archive: Option<&Path>,
) -> io::Result<RecordingMeta> {
    if frames == 0 {
        return Err(invalid("The trim contains no samples"));
    }
    let extension = requested
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default();
    let original = File::open(source)?;
    let metadata = original.metadata()?;
    if file_version::from_metadata(&metadata).as_deref() != Some(version) {
        return Err(invalid("Recording changed while preparing the trim"));
    }
    let mut input = BufReader::new(original);
    let mut audio = BufReader::new(File::open(staged)?);
    let parent = source
        .parent()
        .ok_or_else(|| invalid("Missing recording directory"))?;
    let mut candidate = tempfile::Builder::new()
        .prefix(".graze-trim-")
        .suffix(".tmp")
        .tempfile_in(parent)?;

    {
        let mut output = BufWriter::new(candidate.as_file_mut());
        if extension.eq_ignore_ascii_case("wav") {
            rewrite_wave(&mut input, &mut audio, &mut output, start_frame, frames)?;
        } else {
            rewrite_mp3(&mut input, &mut audio, &mut output)?;
        }
        output.flush()?;
    }
    let mut saved = extract_metadata_as(candidate.path(), extension).map_err(invalid)?;
    if !saved
        .duration_seconds
        .is_some_and(|duration| duration > 0.0)
    {
        return Err(invalid("Could not read the trimmed audio"));
    }

    candidate
        .as_file()
        .set_permissions(metadata.permissions())?;
    candidate.as_file().sync_all()?;
    let check_source = || {
        if file_version::for_path(requested).as_deref() != Some(version)
            || requested.canonicalize()? != source
        {
            return Err(invalid("Recording changed while preparing the trim"));
        }
        Ok(())
    };
    check_source()?;

    // Preserve the original before the atomic replacement so a failed backup leaves the cut pending.
    let archived = if let Some(archive) = archive {
        match fs::create_dir(archive) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                if !fs::symlink_metadata(archive)?.is_dir() {
                    return Err(invalid(
                        "Originals must be a directory in the library folder",
                    ));
                }
            }
            Err(error) => return Err(error),
        }
        Some(copy_original(&mut input, requested, archive)?)
    } else {
        let scratch = tempfile::Builder::new()
            .prefix(ORIGINAL_STAGING_PREFIX)
            .tempdir_in(parent)?;
        let backup = copy_original(&mut input, requested, scratch.path())?;
        check_source()?;
        move_to_trash(backup.as_ref()).map_err(|error| {
            io::Error::other(format!("Could not move the original to the Trash: {error}"))
        })?;
        None
    };

    check_source()?;
    drop(input);
    let installed = candidate.persist(source).map_err(|error| error.error)?;
    if let Some(mut archived) = archived {
        archived.disable_cleanup(true);
    }
    // Rename may change ctime, which is part of the version seen by the watcher.
    saved.file_version = installed
        .metadata()
        .ok()
        .and_then(|metadata| file_version::from_metadata(&metadata))
        .or_else(|| file_version::for_path(source))
        .unwrap_or(saved.file_version);
    saved.file_path = requested.to_string_lossy().into_owned();
    saved.file_name = requested
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    Ok(saved)
}

fn copy_original(
    input: &mut BufReader<File>,
    requested: &Path,
    directory: &Path,
) -> io::Result<TempPath> {
    let name = requested
        .file_name()
        .ok_or_else(|| invalid("Missing recording name"))?;
    let metadata = input.get_ref().metadata()?;
    let mut destination = directory.join(name);
    for number in 2.. {
        match File::create_new(&destination) {
            Ok(mut output) => {
                let backup = TempPath::try_from_path(destination)?;
                input.rewind()?;
                if io::copy(input, &mut output)? != metadata.len() {
                    return Err(invalid("Recording changed while saving the original"));
                }
                output.set_permissions(metadata.permissions())?;
                output.set_times(FileTimes::new().set_modified(metadata.modified()?))?;
                output.sync_all()?;
                return Ok(backup);
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                let mut name = requested.file_stem().unwrap_or_default().to_os_string();
                name.push(format!("_{number}"));
                if let Some(extension) = requested.extension() {
                    name.push(".");
                    name.push(extension);
                }
                destination = directory.join(name);
            }
            Err(error) => return Err(error),
        }
    }
    unreachable!()
}

fn wave_header(input: &mut (impl Read + Seek), length: u64) -> io::Result<([u8; 12], u64)> {
    let start = input.stream_position()?;
    let mut header = [0; 12];
    input.read_exact(&mut header)?;
    let end = start + 8 + u64::from(u32::from_le_bytes(header[4..8].try_into().unwrap()));
    if &header[..4] != b"RIFF" || &header[8..] != b"WAVE" || end < start + 12 || end > length {
        return Err(invalid("Expected a complete RIFF/WAVE file"));
    }
    Ok((header, end))
}

fn wave_encoding(input: &mut (impl Read + Seek), chunk: &Chunk) -> io::Result<(bool, u64)> {
    if chunk.size < 16 {
        return Err(invalid("Incomplete WAV format chunk"));
    }
    input.seek(SeekFrom::Start(chunk.start + 8))?;
    let mut format = [0; 16];
    input.read_exact(&mut format)?;
    let mut encoding = u16::from_le_bytes(format[..2].try_into().unwrap());
    if encoding == 0xfffe && chunk.size >= 40 {
        input.seek(SeekFrom::Current(8))?;
        let mut subtype = [0; 2];
        input.read_exact(&mut subtype)?;
        encoding = u16::from_le_bytes(subtype);
    }
    let block_align = u64::from(u16::from_le_bytes(format[12..14].try_into().unwrap()));
    Ok((matches!(encoding, 1 | 3 | 6 | 7), block_align))
}

fn rewrite_wave(
    input: &mut BufReader<File>,
    audio: &mut BufReader<File>,
    output: &mut (impl Write + Seek),
    start_frame: u64,
    frames: u64,
) -> io::Result<()> {
    let length = input.get_ref().metadata()?.len();
    let prefix = id3v2_prefix(input, length)?;
    copy_bytes(input, output, prefix)?;
    let (header, end) = wave_header(input, length)?;
    output.write_all(&header)?;
    let (_, staged_end) = wave_header(audio, audio.get_ref().metadata()?.len())?;

    let mut staged_format = None;
    let mut staged_data = None;
    while let Some(chunk) = read_chunk(audio, staged_end)? {
        let next = chunk.end;
        match &chunk.id {
            b"fmt " => staged_format = Some(chunk),
            b"data" => staged_data = Some(chunk),
            _ => {}
        }
        audio.seek(SeekFrom::Start(next))?;
    }
    let staged_format = staged_format.ok_or_else(|| invalid("Missing staged WAV format"))?;
    let staged_data = staged_data.ok_or_else(|| invalid("Missing staged WAV audio"))?;
    let (linear, staged_align) = wave_encoding(audio, &staged_format)?;
    if !linear || staged_align.checked_mul(frames) != Some(staged_data.size) || staged_align == 0 {
        return Err(invalid(
            "The staged WAV does not contain the requested frames",
        ));
    }

    let mut original_align = None;
    let mut wrote_data = false;
    while let Some(chunk) = read_chunk(input, end)? {
        match &chunk.id {
            b"fmt " => {
                let (linear, align) = wave_encoding(input, &chunk)?;
                if linear && align != staged_align {
                    return Err(invalid("The staged WAV has a different frame size"));
                }
                original_align = Some(linear.then_some(align));
                if linear {
                    copy_chunk(input, output, &chunk)?;
                } else {
                    copy_chunk(audio, output, &staged_format)?;
                }
            }
            b"data" => {
                if wrote_data {
                    return Err(invalid("WAV has multiple audio data chunks"));
                }
                let align = original_align.ok_or_else(|| invalid("Missing original WAV format"))?;
                if let Some(align) = align {
                    if start_frame
                        .checked_add(frames)
                        .and_then(|end| end.checked_mul(align))
                        .is_none_or(|bytes| bytes > chunk.size)
                    {
                        return Err(invalid("Trim is outside the original WAV audio"));
                    }
                }
                copy_chunk(audio, output, &staged_data)?;
                wrote_data = true;
            }
            b"bext" if chunk.size >= 346 => {
                input.seek(SeekFrom::Start(chunk.start))?;
                copy_bytes(input, output, 8 + 338)?;
                let mut reference = [0; 8];
                input.read_exact(&mut reference)?;
                let reference = u64::from_le_bytes(reference)
                    .checked_add(start_frame)
                    .ok_or_else(|| invalid("BWF time reference overflow"))?;
                output.write_all(&reference.to_le_bytes())?;
                let remaining = chunk.end - input.stream_position()?;
                copy_bytes(input, output, remaining)?;
            }
            b"fact" if chunk.size >= 4 => {
                input.seek(SeekFrom::Start(chunk.start))?;
                copy_bytes(input, output, 8)?;
                write_size(output, frames)?;
                input.seek(SeekFrom::Current(4))?;
                let remaining = chunk.end - input.stream_position()?;
                copy_bytes(input, output, remaining)?;
            }
            _ => copy_chunk(input, output, &chunk)?,
        }
        input.seek(SeekFrom::Start(chunk.end))?;
    }
    if !wrote_data {
        return Err(invalid("Missing original WAV audio"));
    }
    let new_end = output.stream_position()?;
    copy_bytes(input, output, length - end)?;
    output.seek(SeekFrom::Start(prefix + 4))?;
    write_size(output, new_end - prefix - 8)
}

fn rewrite_mp3(
    input: &mut BufReader<File>,
    audio: &mut BufReader<File>,
    output: &mut impl Write,
) -> io::Result<()> {
    let length = input.get_ref().metadata()?.len();
    let leading = id3v2_prefix(input, length)?;
    let trailing = mp3_tail_start(input, leading, length)?;
    let staged_len = audio.get_ref().metadata()?.len();
    let staged_start = id3v2_prefix(audio, staged_len)?;
    let staged_end = mp3_tail_start(audio, staged_start, staged_len)?;
    input.rewind()?;
    copy_bytes(input, output, leading)?;
    // Keep the encoder's new Xing/LAME frame for the new gapless boundaries.
    audio.seek(SeekFrom::Start(staged_start))?;
    copy_bytes(audio, output, staged_end - staged_start)?;
    input.seek(SeekFrom::Start(trailing))?;
    copy_bytes(input, output, length - trailing)
}

fn mp3_tail_start(input: &mut (impl Read + Seek), start: u64, mut end: u64) -> io::Result<u64> {
    if end - start >= 128 {
        input.seek(SeekFrom::Start(end - 128))?;
        let mut signature = [0; 4];
        input.read_exact(&mut signature[..3])?;
        if &signature[..3] == b"TAG" {
            end -= 128;
            if end - start >= 227 {
                input.seek(SeekFrom::Start(end - 227))?;
                input.read_exact(&mut signature)?;
                if &signature == b"TAG+" {
                    end -= 227;
                }
            }
        }
    }
    if end - start >= 32 {
        input.seek(SeekFrom::Start(end - 32))?;
        let mut footer = [0; 32];
        input.read_exact(&mut footer)?;
        if &footer[..8] == b"APETAGEX" {
            let size = u64::from(u32::from_le_bytes(footer[12..16].try_into().unwrap()));
            let flags = u32::from_le_bytes(footer[20..24].try_into().unwrap());
            let full_size = size + if flags & (1 << 31) != 0 { 32 } else { 0 };
            if size < 32 || full_size > end - start {
                return Err(invalid("Invalid MP3 APE tag size"));
            }
            end -= full_size;
        }
    }
    Ok(end)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn chunk(id: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut bytes = id.to_vec();
        write_size(&mut bytes, payload.len() as u64).unwrap();
        bytes.extend(payload);
        if payload.len() % 2 != 0 {
            bytes.push(0);
        }
        bytes
    }

    fn wave(chunks: &[&[u8]]) -> Vec<u8> {
        chunk(b"RIFF", &[b"WAVE".as_slice(), &chunks.concat()].concat())
    }

    const PCM_FORMAT: &[u8] = b"\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0";

    fn pcm(samples: impl IntoIterator<Item = i16>) -> Vec<u8> {
        chunk(
            b"data",
            &samples
                .into_iter()
                .flat_map(i16::to_le_bytes)
                .collect::<Vec<_>>(),
        )
    }

    #[test]
    fn installs_the_sample_exact_cut_and_preserves_broadcast_metadata() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("take.WAV");
        let stage = directory.path().join("export.tmp");
        let fmt = chunk(b"fmt ", PCM_FORMAT);
        let title = chunk(b"INAM", b"Field take\0");
        let info = chunk(b"LIST", &[b"INFO".as_slice(), title.as_slice()].concat());
        let mut junk = chunk(b"JUNK", b"abc");
        *junk.last_mut().unwrap() = 0x5a;
        let xml = chunk(b"iXML", b"<BWFXML/>");
        let mut bext = [0; 603];
        bext[..9].copy_from_slice(b"Night rec");
        bext[320..338].copy_from_slice(b"2025-12-3123:59:59");
        let reference = 86_400_u64 * 8_000 - 2;
        bext[338..346].copy_from_slice(&reference.to_le_bytes());
        fs::write(
            &source,
            wave(&[
                &fmt,
                &chunk(b"bext", &bext),
                &info,
                &junk,
                &pcm(0..20),
                &xml,
            ]),
        )
        .unwrap();
        fs::write(&stage, wave(&[&fmt, &pcm(10..16)])).unwrap();
        let original = file_version::for_path(&source).unwrap();

        let target = source.canonicalize().unwrap();
        let archive = directory.path().join("Originals");
        let saved =
            replace_recording(&source, &target, &stage, &original, 10, 6, Some(&archive)).unwrap();

        assert_eq!(saved.duration_seconds, Some(6.0 / 8_000.0));
        assert_eq!(saved.title.as_deref(), Some("Field take"));
        assert_eq!(saved.time_reference, Some(reference as i64 + 10));
        assert_eq!(
            saved.recorded_at.as_deref(),
            Some("2026-01-01T00:00:00.001")
        );
        assert_ne!(saved.file_version, original);
        assert_eq!(file_version::for_path(&source), Some(saved.file_version));
        bext[338..346].copy_from_slice(&(reference + 10).to_le_bytes());
        assert_eq!(
            fs::read(&source).unwrap(),
            wave(&[
                &fmt,
                &chunk(b"bext", &bext),
                &info,
                &junk,
                &pcm(10..16),
                &xml
            ])
        );
    }

    #[test]
    fn keeps_the_source_when_the_candidate_is_invalid_or_the_source_changed() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("take.wav");
        let stage = directory.path().join("export.tmp");
        let fmt = chunk(b"fmt ", PCM_FORMAT);
        let original = wave(&[&fmt, &pcm(1..8)]);
        fs::write(&source, &original).unwrap();
        fs::write(&stage, wave(&[&fmt, &pcm(2..5)])).unwrap();
        let version = file_version::for_path(&source).unwrap();

        assert!(replace_recording(&source, &source, &stage, &version, 1, 4, None).is_err());
        assert!(replace_recording(&source, &source, &stage, "stale", 1, 3, None).is_err());
        assert_eq!(fs::read(&source).unwrap(), original);
        assert_eq!(
            file_version::for_path(&source).as_deref(),
            Some(version.as_str())
        );
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 2);
    }

    #[test]
    fn archives_the_uncut_file_without_overwriting_an_existing_original() {
        let library = tempfile::tempdir().unwrap();
        let archive = library.path().join("Originals");
        let folder = library.path().join("2026");
        fs::create_dir(&folder).unwrap();
        let source = folder.canonicalize().unwrap().join("take.WAV");
        let stage = folder.join("export.tmp");
        let fmt = chunk(b"fmt ", PCM_FORMAT);
        let original = wave(&[&fmt, &pcm(1..8)]);
        let cut = wave(&[&fmt, &pcm(2..5)]);
        fs::write(&source, &original).unwrap();
        fs::write(&stage, &cut).unwrap();
        let version = file_version::for_path(&source).unwrap();

        fs::write(&archive, b"blocked").unwrap();
        assert!(
            replace_recording(&source, &source, &stage, &version, 1, 3, Some(&archive)).is_err()
        );
        assert_eq!(fs::read(&source).unwrap(), original);
        assert_eq!(
            file_version::for_path(&source).as_deref(),
            Some(version.as_str())
        );

        fs::remove_file(&archive).unwrap();
        fs::create_dir(&archive).unwrap();
        fs::write(archive.join("take.WAV"), b"existing").unwrap();
        replace_recording(&source, &source, &stage, &version, 1, 3, Some(&archive)).unwrap();
        assert_eq!(fs::read(&source).unwrap(), cut);
        assert_eq!(fs::read(archive.join("take.WAV")).unwrap(), b"existing");
        assert_eq!(fs::read(archive.join("take_2.WAV")).unwrap(), original);
    }

    #[test]
    fn retains_mp3_tags_around_the_new_audio_frames() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("take.mp3");
        let stage = directory.path().join("export.tmp");
        let mut frame = [0; 417];
        frame[..4].copy_from_slice(&[0xff, 0xfb, 0x90, 0x64]);
        let tag = b"ID3\x03\0\0\0\0\0\x15TIT2\0\0\0\x0b\0\0\0Field take";
        let mut trailer = [0; 128];
        trailer[..3].copy_from_slice(b"TAG");
        trailer[3..13].copy_from_slice(b"Field take");
        fs::write(
            &source,
            [tag.as_slice(), &frame.repeat(8), &trailer].concat(),
        )
        .unwrap();
        let mut info_frame = frame;
        info_frame[36..48].copy_from_slice(b"Info\0\0\0\x01\0\0\0\x04");
        let cut = [info_frame.as_slice(), &frame.repeat(4)].concat();
        fs::write(&stage, &cut).unwrap();
        let version = file_version::for_path(&source).unwrap();

        let target = source.canonicalize().unwrap();
        let archive = directory.path().join("Originals");
        let saved = replace_recording(
            &source,
            &target,
            &stage,
            &version,
            1152,
            4608,
            Some(&archive),
        )
        .unwrap();

        assert_eq!(saved.title.as_deref(), Some("Field take"));
        assert_eq!(
            fs::read(&source).unwrap(),
            [tag.as_slice(), &cut, &trailer].concat()
        );
    }
}
