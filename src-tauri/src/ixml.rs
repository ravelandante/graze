use crate::catalogue::Catalogue;
use crate::wave_tags::invalid;
use quick_xml::{events::Event, Reader};
use std::io;
use std::ops::Range;

#[derive(Default)]
struct CataloguePosition {
    root_end: Option<Range<usize>>,
    user_end: Option<Range<usize>>,
    element: Option<Range<usize>>,
    content: Option<Range<usize>>,
}

fn positions(xml: &str) -> io::Result<CataloguePosition> {
    let mut reader = Reader::from_str(xml);
    let mut position = CataloguePosition::default();
    let mut depth: usize = 0;
    let mut root = false;
    let mut user = false;
    let mut catalogue = None;
    loop {
        let start = reader.buffer_position() as usize;
        let event = reader.read_event().map_err(invalid)?;
        let end = reader.buffer_position() as usize;
        match event {
            Event::Start(ref node) | Event::Empty(ref node) => {
                let empty = matches!(event, Event::Empty(_));
                match (depth, node.name().as_ref()) {
                    (0, b"BWFXML") => {
                        root = true;
                        if empty {
                            position.root_end = Some(end - 2..end);
                        }
                    }
                    (1, b"USER") if root && position.user_end.is_none() => {
                        user = !empty;
                        if empty {
                            position.user_end = Some(end - 2..end);
                        }
                    }
                    (2, b"GRAZE_CATALOGUE") if user && position.element.is_none() => {
                        if empty {
                            position.element = Some(start..end);
                        } else {
                            catalogue = Some((start, end));
                        }
                    }
                    _ => {}
                }
                depth += usize::from(!empty);
            }
            Event::End(ref node) => {
                depth = depth
                    .checked_sub(1)
                    .ok_or_else(|| invalid("Unexpected iXML closing tag"))?;
                match (depth, node.name().as_ref()) {
                    (0, b"BWFXML") => position.root_end = Some(start..start),
                    (1, b"USER") if user => {
                        position.user_end = Some(start..start);
                        user = false;
                    }
                    (2, b"GRAZE_CATALOGUE") if user => {
                        if let Some((element_start, content_start)) = catalogue.take() {
                            position.element = Some(element_start..end);
                            position.content = Some(content_start..start);
                        }
                    }
                    _ => {}
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if !root || depth != 0 || position.root_end.is_none() {
        return Err(invalid("Expected a complete BWFXML document"));
    }
    Ok(position)
}

pub(crate) fn read_catalogue(xml: &[u8]) -> Option<Catalogue> {
    let xml = std::str::from_utf8(xml).ok()?.trim_end_matches('\0');
    let content = positions(xml).ok()?.content?;
    let json = quick_xml::escape::unescape(&xml[content]).ok()?;
    serde_json::from_str(&json).ok()
}

pub(crate) fn write_catalogue(xml: &[u8], catalogue: &Catalogue) -> io::Result<Vec<u8>> {
    let source = std::str::from_utf8(xml).map_err(invalid)?;
    let mut xml = source.trim_end_matches('\0').to_owned();
    let position = positions(&xml)?;
    let json = serde_json::to_string(catalogue).map_err(invalid)?;
    let element = format!(
        "<GRAZE_CATALOGUE>{}</GRAZE_CATALOGUE>",
        quick_xml::escape::escape(&json)
    );
    if let Some(range) = position.element {
        xml.replace_range(range, &element);
    } else if let Some(range) = position.user_end {
        if range.is_empty() {
            xml.insert_str(range.start, &element);
        } else {
            xml.replace_range(range, &format!(">{element}</USER>"));
        }
    } else if let Some(range) = position.root_end {
        let user = format!("<USER>{element}</USER>");
        if range.is_empty() {
            xml.insert_str(range.start, &user);
        } else {
            xml.replace_range(range, &format!(">{user}</BWFXML>"));
        }
    }
    // Preserve any recorder-specific NUL terminators inside the iXML chunk.
    xml.push_str(&source[source.trim_end_matches('\0').len()..]);
    Ok(xml.into_bytes())
}
