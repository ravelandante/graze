use crate::catalogue::{Catalogue, CatalogueFields};
use crate::ixml;
use crate::metadata::id3v2_prefix;
use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom, Write};
use std::path::Path;

const MAX_IXML_BYTES: u64 = 16 * 1024 * 1024;

fn read_ixml(input: &mut impl Read, size: u64) -> io::Result<Vec<u8>> {
    if size > MAX_IXML_BYTES {
        return Err(invalid("iXML chunk is too large"));
    }
    let mut xml = vec![0; size as usize];
    input.read_exact(&mut xml)?;
    Ok(xml)
}

fn write_ixml(output: &mut impl Write, xml: &[u8], fields: &CatalogueFields) -> io::Result<()> {
    let xml = ixml::write_catalogue(xml, &fields.catalogue)?;
    output.write_all(b"iXML")?;
    write_size(output, xml.len() as u64)?;
    output.write_all(&xml)?;
    if xml.len() % 2 != 0 {
        output.write_all(&[0])?;
    }
    Ok(())
}

pub(crate) fn read_wave_catalogue(path: &Path) -> Option<Catalogue> {
    let mut input = BufReader::new(File::open(path).ok()?);
    let length = input.get_ref().metadata().ok()?.len();
    let prefix = id3v2_prefix(&mut input, length).ok()?;
    input.seek(SeekFrom::Start(prefix)).ok()?;
    let (_, limit) = wave_header(&mut input, length).ok()?;
    while let Some(chunk) = read_chunk(&mut input, limit).ok()? {
        if chunk.id == *b"iXML" {
            if let Ok(xml) = read_ixml(&mut input, chunk.size) {
                if let Some(catalogue) = ixml::read_catalogue(&xml) {
                    return Some(catalogue);
                }
            }
        }
        input.seek(SeekFrom::Start(chunk.end)).ok()?;
    }
    None
}

type Tags<'a> = [(&'a [u8; 4], Option<&'a str>); 2];

pub(crate) fn wave_header(
    input: &mut (impl Read + Seek),
    file_len: u64,
) -> io::Result<([u8; 12], u64)> {
    let offset = input.stream_position()?;
    let mut header = [0; 12];
    input.read_exact(&mut header)?;
    if &header[..4] != b"RIFF" || &header[8..] != b"WAVE" {
        return Err(invalid("Expected a RIFF/WAVE file"));
    }
    let riff_end = offset + 8 + read_size(&header[4..8]);
    if !(offset + 12..=file_len).contains(&riff_end) {
        return Err(invalid("Invalid WAV size"));
    }
    Ok((header, riff_end))
}

pub(crate) fn rewrite_wave(
    input: &mut (impl Read + Seek),
    output: &mut (impl Write + Seek),
    file_len: u64,
    fields: &CatalogueFields,
) -> io::Result<()> {
    let prefix = id3v2_prefix(input, file_len)?;
    copy_bytes(input, output, prefix)?;
    let (header, riff_end) = wave_header(input, file_len)?;
    output.write_all(&header)?;

    let tags = [
        (b"INAM", fields.title.as_deref()),
        (b"ICMT", fields.notes.as_deref()),
    ];
    // Symphonia exposes the first INFO list and stops scanning at the audio data.
    let mut pending_tags = Some(&tags);
    let mut wrote_xml = false;
    let mut unpadded_tail = false;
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
        if &chunk.id == b"iXML" && !wrote_xml {
            let xml = read_ixml(input, chunk.size)?;
            write_ixml(output, &xml, fields)?;
            wrote_xml = true;
            input.seek(SeekFrom::Start(chunk.end))?;
        } else {
            copy_chunk(input, output, &chunk)?;
            unpadded_tail = chunk.size % 2 != 0 && chunk.end == chunk.payload_end();
        }
    }
    if !wrote_xml {
        if unpadded_tail {
            output.write_all(&[0])?;
        }
        write_ixml(output, b"<BWFXML/>", fields)?;
    }

    let output_end = output.stream_position()?;
    copy_bytes(input, output, file_len - riff_end)?;
    output.seek(SeekFrom::Start(prefix + 4))?;
    write_size(output, output_end - prefix - 8)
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

pub(crate) fn invalid(message: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalogue::save_catalogue;
    use crate::file_version;
    use crate::metadata::extract_metadata_sync;
    use std::fs;

    fn test_catalogue() -> Catalogue {
        Catalogue {
            tags: vec!["Coast & sea".into(), "鳥".into()],
            location: Some("Rock <pool>".into()),
            mic: Some("A\nB".into()),
            perspective: Some("distant".into()),
            point: Some(crate::catalogue::Point {
                latitude: 0.1 + 0.2,
                longitude: -179.999_999_999_9,
            }),
            ..Default::default()
        }
    }

    fn save_wave_tags(path: &Path, title: Option<&str>, notes: Option<&str>) -> io::Result<()> {
        save_catalogue(
            path,
            &path.canonicalize()?,
            &file_version::for_path(path).unwrap(),
            &CatalogueFields {
                title: title.map(str::to_owned),
                notes: notes.map(str::to_owned),
                catalogue: test_catalogue(),
            },
        )
        .map(|_| ())
    }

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
        let xml_payload =
            b"<BWFXML> <USER><OTHER>Keep &amp; copy</OTHER></USER><SCENE>1</SCENE></BWFXML>\0";
        let xml = chunk(b"iXML", xml_payload);
        let original = wave(&[&fmt, &bext, &junk, &original_info, &labels, &audio, &xml]);
        fs::write(&path, &original).unwrap();

        save_wave_tags(&path, Some("Café"), Some("Take two")).unwrap();
        let xml = chunk(
            b"iXML",
            &ixml::write_catalogue(xml_payload, &test_catalogue()).unwrap(),
        );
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
        assert_eq!(meta.catalogue, Some(test_catalogue()));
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
            wave(&[
                &fmt,
                &new_info,
                &audio,
                &info(&[unknown]),
                &chunk(
                    b"iXML",
                    &ixml::write_catalogue(b"<BWFXML/>", &test_catalogue()).unwrap()
                ),
            ])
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
