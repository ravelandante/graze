use crate::metadata::{extract_metadata_sync, trim_riff_tag};
use std::fs::{self, File, Metadata};
use std::io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_fs::FsExt;
use tempfile::Builder;

pub(crate) static WAVE_SAVE: Mutex<()> = Mutex::new(());

#[tauri::command]
pub async fn write_wave_tags(
    app: tauri::AppHandle,
    file_path: String,
    title: Option<String>,
    comment: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let requested = Path::new(&file_path);
        if !requested
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("wav"))
        {
            return Err("Expected a WAV file".to_string());
        }
        let path = requested.canonicalize().map_err(|e| e.to_string())?;
        let fs_scope = app.fs_scope();
        if fs_scope.is_forbidden(&path)
            || !(fs_scope.is_allowed(&path) || app.asset_protocol_scope().is_allowed(&path))
        {
            return Err("WAV file is outside Graze's file scope".to_string());
        }
        let _save = WAVE_SAVE.lock().map_err(|e| e.to_string())?;
        save_wave_tags(&path, title.as_deref(), comment.as_deref()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn save_wave_tags(path: &Path, title: Option<&str>, comment: Option<&str>) -> io::Result<()> {
    let tags = [(b"INAM", title), (b"ICMT", comment)];
    if [title, comment]
        .into_iter()
        .flatten()
        .any(|tag| tag.contains('\0'))
    {
        return Err(invalid("WAV tags cannot contain a null character"));
    }

    let metadata = fs::metadata(path)?;
    if !metadata.is_file() {
        return Err(invalid("Expected a regular WAV file"));
    }
    let mut input = BufReader::new(File::open(path)?);
    let original = input.get_ref().metadata()?;
    let parent = path
        .parent()
        .ok_or_else(|| invalid("Missing WAV directory"))?;
    // A non-audio suffix keeps the candidate out of watched libraries.
    let mut candidate = Builder::new()
        .prefix(".graze-")
        .suffix(".tmp")
        .tempfile_in(parent)?;

    {
        let mut output = BufWriter::new(candidate.as_file_mut());
        rewrite_wave(&mut input, &mut output, original.len(), &tags)?;
        output.flush()?;
    }

    let candidate_path = candidate
        .path()
        .to_str()
        .ok_or_else(|| invalid("Invalid WAV path"))?;
    let saved = extract_metadata_sync(candidate_path).map_err(invalid)?;
    if saved.title.as_deref().map(trim_riff_tag) != title
        || saved.notes.as_deref().map(trim_riff_tag) != comment
    {
        return Err(invalid("Edited WAV tags could not be verified"));
    }
    candidate
        .as_file()
        .set_permissions(original.permissions())?;
    candidate.as_file().sync_all()?;
    if !same_file_version(&original, &fs::metadata(path)?)? {
        return Err(io::Error::other("WAV changed during the save"));
    }
    drop(input);
    candidate.persist(path).map_err(|e| e.error)?;
    Ok(())
}

fn same_file_version(original: &Metadata, current: &Metadata) -> io::Result<bool> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (original.dev(), original.ino()) != (current.dev(), current.ino()) {
            return Ok(false);
        }
    }
    Ok(original.len() == current.len() && original.modified()? == current.modified()?)
}

type Tags<'a> = [(&'a [u8; 4], Option<&'a str>); 2];

fn rewrite_wave(
    input: &mut (impl Read + Seek),
    output: &mut (impl Write + Seek),
    file_len: u64,
    tags: &Tags<'_>,
) -> io::Result<()> {
    let mut header = [0; 12];
    input.read_exact(&mut header)?;
    if &header[..4] != b"RIFF" || &header[8..] != b"WAVE" {
        return Err(invalid("Expected a RIFF/WAVE file"));
    }
    let riff_end = 8 + read_size(&header[4..8]);
    if !(12..=file_len).contains(&riff_end) {
        return Err(invalid("Invalid WAV size"));
    }
    output.write_all(&header)?;

    // Symphonia exposes the first INFO list and stops scanning at the audio data.
    let mut pending_tags = Some(tags);
    while let Some(chunk) = read_chunk(input, riff_end)? {
        if &chunk.id == b"LIST" && chunk.size >= 4 {
            let mut list_type = [0; 4];
            input.read_exact(&mut list_type)?;
            if &list_type == b"INFO" {
                write_info(input, output, chunk.payload_end(), pending_tags.take())?;
                input.seek(SeekFrom::Start(chunk.end))?;
                continue;
            }
        }
        if &chunk.id == b"data" {
            if let Some(tags) = pending_tags.take() {
                if tags.iter().any(|(_, value)| value.is_some()) {
                    write_info(input, output, chunk.start + 8, Some(tags))?;
                }
            }
        }
        copy_chunk(input, output, &chunk)?;
    }

    let output_end = output.stream_position()?;
    copy_bytes(input, output, file_len - riff_end)?;
    output.seek(SeekFrom::Start(4))?;
    write_size(output, output_end - 8)
}

fn write_info(
    input: &mut (impl Read + Seek),
    output: &mut (impl Write + Seek),
    end: u64,
    tags: Option<&Tags<'_>>,
) -> io::Result<()> {
    let start = output.stream_position()?;
    output.write_all(b"LIST\0\0\0\0INFO")?;
    for (id, value) in tags.into_iter().flatten() {
        if let Some(value) = value {
            let size = value.len() as u64 + 1;
            output.write_all(*id)?;
            write_size(output, size)?;
            output.write_all(value.as_bytes())?;
            output.write_all(if size % 2 == 0 { &[0] } else { &[0, 0] })?;
        }
    }
    while let Some(chunk) = read_chunk(input, end)? {
        match &chunk.id.map(|byte| byte.to_ascii_uppercase()) {
            b"INAM" | b"TITL" | b"ICMT" | b"CMNT" | b"COMM" => {
                input.seek(SeekFrom::Start(chunk.end))?;
            }
            _ => copy_chunk(input, output, &chunk)?,
        }
    }
    let end = output.stream_position()?;
    output.seek(SeekFrom::Start(start + 4))?;
    write_size(output, end - start - 8)?;
    output.seek(SeekFrom::Start(end))?;
    if (end - start) % 2 != 0 {
        output.write_all(&[0])?;
    }
    Ok(())
}

pub(crate) struct Chunk {
    pub id: [u8; 4],
    pub start: u64,
    pub size: u64,
    pub end: u64,
}

impl Chunk {
    fn payload_end(&self) -> u64 {
        self.start + 8 + self.size
    }
}

pub(crate) fn read_chunk(input: &mut (impl Read + Seek), limit: u64) -> io::Result<Option<Chunk>> {
    let start = input.stream_position()?;
    if start == limit {
        return Ok(None);
    }
    if start + 8 > limit {
        return Err(invalid("Incomplete WAV chunk header"));
    }
    let mut id = [0; 4];
    let mut size = [0; 4];
    input.read_exact(&mut id)?;
    input.read_exact(&mut size)?;
    let size = read_size(&size);
    let payload_end = start + 8 + size;
    if payload_end > limit {
        return Err(invalid("WAV chunk extends past its container"));
    }
    // Some writers omit padding after the final chunk.
    let end = (payload_end + size % 2).min(limit);
    Ok(Some(Chunk {
        id,
        start,
        size,
        end,
    }))
}

pub(crate) fn copy_chunk(
    input: &mut (impl Read + Seek),
    output: &mut impl Write,
    chunk: &Chunk,
) -> io::Result<()> {
    input.seek(SeekFrom::Start(chunk.start))?;
    copy_bytes(input, output, chunk.end - chunk.start)
}

pub(crate) fn copy_bytes(
    input: &mut impl Read,
    output: &mut impl Write,
    size: u64,
) -> io::Result<()> {
    if io::copy(&mut input.take(size), output)? != size {
        return Err(invalid("Incomplete WAV chunk"));
    }
    Ok(())
}

fn read_size(bytes: &[u8]) -> u64 {
    u32::from_le_bytes(bytes.try_into().unwrap()).into()
}

pub(crate) fn write_size(output: &mut impl Write, size: u64) -> io::Result<()> {
    let size =
        u32::try_from(size).map_err(|_| invalid("Edited WAV exceeds the RIFF size limit"))?;
    output.write_all(&size.to_le_bytes())
}

pub(crate) fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunk(id: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut bytes = id.to_vec();
        bytes.extend_from_slice(&(data.len() as u32).to_le_bytes());
        bytes.extend_from_slice(data);
        if data.len() % 2 != 0 {
            bytes.push(0);
        }
        bytes
    }

    fn info(tags: &[Vec<u8>]) -> Vec<u8> {
        chunk(b"LIST", &[b"INFO".as_slice(), &tags.concat()].concat())
    }

    fn wave(chunks: &[&[u8]]) -> Vec<u8> {
        chunk(b"RIFF", &[b"WAVE".as_slice(), &chunks.concat()].concat())
    }

    fn pcm_format() -> Vec<u8> {
        chunk(
            b"fmt ",
            &[1, 0, 1, 0, 128, 187, 0, 0, 0, 119, 1, 0, 2, 0, 16, 0],
        )
    }

    #[test]
    fn saves_and_clears_tags_without_changing_broadcast_wave_chunks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recording.WAV");
        let fmt = pcm_format();
        let mut broadcast_metadata = [0; 603];
        broadcast_metadata[..9].copy_from_slice(b"field rec");
        broadcast_metadata[256..264].copy_from_slice(b"Recorder");
        broadcast_metadata[338..346].copy_from_slice(&123_456_u64.to_le_bytes());
        let bext = chunk(b"bext", &broadcast_metadata);
        let mut junk = chunk(b"JUNK", &[9, 8, 7]);
        *junk.last_mut().unwrap() = 0x5a;
        let artist = chunk(b"IART", b"Field team\0\0");
        let other_tag = chunk(b"XTRA", b"preserve!");
        let original_info = info(&[
            chunk(b"TITL", b"Old title\0"),
            artist.clone(),
            chunk(b"ICMT", b"Old comment\0"),
            other_tag.clone(),
        ]);
        let labels = chunk(b"LIST", b"adtl");
        let audio = chunk(b"data", &[1, 0, 2, 0, 3, 0]);
        let xml = chunk(b"iXML", b"<BWFXML/>");
        let original = wave(&[&fmt, &bext, &junk, &original_info, &labels, &audio, &xml]);
        fs::write(&path, &original).unwrap();

        save_wave_tags(&path, Some("Café"), Some("Take two")).unwrap();
        let updated_info = info(&[
            chunk(b"INAM", "Café\0".as_bytes()),
            chunk(b"ICMT", b"Take two\0"),
            artist.clone(),
            other_tag.clone(),
        ]);
        assert_eq!(
            fs::read(&path).unwrap(),
            wave(&[&fmt, &bext, &junk, &updated_info, &labels, &audio, &xml])
        );
        let meta = extract_metadata_sync(path.to_str().unwrap()).unwrap();
        assert_eq!(meta.title.as_deref(), Some("Café"));
        assert_eq!(meta.notes.as_deref(), Some("Take two"));
        assert_eq!(meta.time_reference, Some(123_456));
        assert_eq!(meta.originator.as_deref(), Some("Recorder"));

        save_wave_tags(&path, None, None).unwrap();
        let cleared_info = info(&[artist, other_tag]);
        assert_eq!(
            fs::read(&path).unwrap(),
            wave(&[&fmt, &bext, &junk, &cleared_info, &labels, &audio, &xml])
        );
        let meta = extract_metadata_sync(path.to_str().unwrap()).unwrap();
        assert_eq!((meta.title, meta.notes), (None, None));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn adds_readable_tags_when_the_existing_info_list_follows_audio() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recording.wav");
        let fmt = pcm_format();
        let audio = chunk(b"data", &[1, 0, 2, 0]);
        let unknown = chunk(b"XTRA", b"Keep");
        let original_info = info(&[chunk(b"CMNT", b"Old!\0"), unknown.clone()]);
        fs::write(&path, wave(&[&fmt, &audio, &original_info])).unwrap();

        save_wave_tags(&path, Some("New"), None).unwrap();
        let new_info = info(&[chunk(b"INAM", b"New\0")]);
        assert_eq!(
            fs::read(&path).unwrap(),
            wave(&[&fmt, &new_info, &audio, &info(&[unknown])])
        );
    }

    #[test]
    fn validation_failure_leaves_the_source_and_cleans_up_the_candidate() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("invalid.wav");
        let source = wave(&[&pcm_format(), &chunk(b"JUNK", b"no audio data")]);
        fs::write(&path, &source).unwrap();

        assert!(save_wave_tags(&path, Some("New"), None).is_err());
        assert_eq!(fs::read(&path).unwrap(), source);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
