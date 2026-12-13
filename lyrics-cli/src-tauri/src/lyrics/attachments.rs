use std::collections::BTreeMap;
use std::io;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use super::cache::{read_json, write_json};
use super::lrclib::TrackQuery;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AttachmentSource {
    File,
    Lrclib,
}

#[derive(Deserialize, Serialize)]
pub struct Attachment {
    pub source: AttachmentSource,
    pub lrc: String,
}

pub struct Attachments {
    path: PathBuf,
    entries: BTreeMap<String, Attachment>,
}

impl Attachments {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            entries: BTreeMap::new(),
        }
    }

    pub fn load(&mut self) -> io::Result<()> {
        self.entries = read_json(&self.path)?;
        Ok(())
    }

    pub fn get(&self, track: &TrackQuery) -> Option<&Attachment> {
        self.entries.get(&track.key())
    }

    pub fn set(&mut self, track: &TrackQuery, value: Option<Attachment>) -> io::Result<()> {
        let key = track.key();
        let previous = match value {
            Some(attachment) => self.entries.insert(key.clone(), attachment),
            None => self.entries.remove(&key),
        };
        if let Err(error) = write_json(&self.path, &self.entries) {
            self.entries.remove(&key);
            if let Some(previous) = previous {
                self.entries.insert(key, previous);
            }
            return Err(error);
        }
        Ok(())
    }
}
