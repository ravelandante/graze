use std::path::{Path, PathBuf};

use super::track::Track;
use crate::file_version;

/// A bound in case the wanted list ever grows; the neighbours are only two.
const CAPACITY: usize = 4;

struct Preload {
    path: PathBuf,
    version: String,
    track: Track,
}

/// The starts of the recordings likely to play next, decoded ahead.
#[derive(Default)]
pub struct Preloads {
    wanted: Vec<(PathBuf, String)>,
    entries: Vec<Preload>,
}

impl Preloads {
    /// Replaces the recordings to preload, keeping those already decoded.
    pub fn want(&mut self, wanted: Vec<(PathBuf, String)>) {
        self.entries.retain(|entry| {
            wanted
                .iter()
                .any(|(path, version)| *path == entry.path && *version == entry.version)
        });
        self.wanted = wanted;
    }

    /// The next recording still to preload.
    pub fn next_missing(&self) -> Option<(PathBuf, String)> {
        self.wanted
            .iter()
            .find(|(path, version)| {
                !self
                    .entries
                    .iter()
                    .any(|entry| entry.path == *path && entry.version == *version)
            })
            .cloned()
    }

    pub fn insert(&mut self, path: PathBuf, version: String, track: Track) {
        self.entries.push(Preload {
            path,
            version,
            track,
        });
        if self.entries.len() > CAPACITY {
            self.entries.remove(0);
        }
    }

    /// Stops asking for a recording, such as one that failed to preload.
    pub fn forget(&mut self, path: &Path) {
        self.wanted.retain(|(wanted, _)| wanted != path);
        self.entries.retain(|entry| entry.path != path);
    }

    /// Takes a preloaded start, if the file still has `version`.
    pub fn take(&mut self, path: &Path, version: &str) -> Option<Track> {
        let index = self
            .entries
            .iter()
            .position(|entry| entry.path == path && entry.version == version)?;
        let entry = self.entries.remove(index);
        self.wanted.retain(|(wanted, _)| wanted != path);
        (file_version::for_path(path).as_deref() == Some(version)).then_some(entry.track)
    }

    /// Drops every preload, whose samples suit only the output they were made for.
    pub fn clear(&mut self) {
        self.entries.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::playback::convert::Converter;
    use crate::playback::source::tests::counting_wav;
    use crate::playback::source::Source;
    use std::fs::File;

    fn write_wav(path: &Path, frames: u32) -> String {
        std::io::copy(&mut counting_wav(frames), &mut File::create(path).unwrap()).unwrap();
        file_version::for_path(path).unwrap()
    }

    fn open(path: &Path) -> Track {
        let source = Source::open("count.wav", File::open(path).unwrap()).unwrap();
        Track::new(source, Converter::new(48_000, 1, 48_000, 1).unwrap(), false)
    }

    #[test]
    fn hands_out_a_preload_only_while_the_file_is_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.wav");
        let version = write_wav(&path, 1_000);
        let mut preloads = Preloads::default();
        preloads.want(vec![(path.clone(), version.clone())]);
        assert_eq!(
            preloads.next_missing(),
            Some((path.clone(), version.clone()))
        );
        preloads.insert(path.clone(), version.clone(), open(&path));
        assert_eq!(preloads.next_missing(), None);
        assert!(preloads.take(&path, &version).is_some());
        assert!(preloads.take(&path, &version).is_none());

        preloads.insert(path.clone(), version.clone(), open(&path));
        write_wav(&path, 2_000);
        assert!(preloads.take(&path, &version).is_none());
    }

    #[test]
    fn keeps_only_wanted_and_recent_preloads() {
        let dir = tempfile::tempdir().unwrap();
        let mut preloads = Preloads::default();
        let mut wanted = Vec::new();
        for name in ["a", "b", "c", "d", "e"] {
            let path = dir.path().join(format!("{name}.wav"));
            let version = write_wav(&path, 1_000);
            preloads.insert(path.clone(), version.clone(), open(&path));
            wanted.push((path, version));
        }
        let oldest = &wanted[0];
        assert!(preloads.take(&oldest.0, &oldest.1).is_none());
        preloads.want(wanted[3..].to_vec());
        assert!(preloads.take(&wanted[2].0, &wanted[2].1).is_none());
        assert!(preloads.take(&wanted[4].0, &wanted[4].1).is_some());
    }
}
