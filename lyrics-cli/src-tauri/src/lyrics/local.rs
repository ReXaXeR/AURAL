use std::io::Cursor;

use lofty::config::ParseOptions;
use lofty::file::AudioFile;
use lofty::flac::FlacFile;
use lofty::id3::v2::{Frame, FrameId, SyncTextContentType, SynchronizedTextFrame, TimestampFormat};
use lofty::mpeg::MpegFile;

use super::lrc::{parse, LrcError};

fn syncsafe(length: usize) -> [u8; 4] {
    [21, 14, 7, 0].map(|shift| ((length >> shift) & 0x7f) as u8)
}

fn mpeg_fixture(frames: &[(&[u8; 4], &[u8])]) -> MpegFile {
    let mut tag = Vec::new();
    for (name, body) in frames {
        tag.extend(*name);
        tag.extend(syncsafe(body.len()));
        tag.extend([0, 0]);
        tag.extend(*body);
    }
    let mut file = b"ID3\x04\x00\x00".to_vec();
    file.extend(syncsafe(tag.len()));
    file.extend(tag);
    // MPEG-1 Layer III, 128 kbps, 44.1 kHz, no padding, silent side information.
    let mut frame = [0; 417];
    frame[..4].copy_from_slice(&[0xff, 0xfb, 0x90, 0x64]);
    for _ in 0..4 {
        file.extend(frame);
    }
    MpegFile::read_from(&mut Cursor::new(file), ParseOptions::new()).unwrap()
}

#[test]
fn lofty_reads_sylt_with_millisecond_timestamps() {
    // ID3v2.4 SYLT: UTF-8, eng, milliseconds, lyrics, empty description.
    let mut payload = b"\x03eng\x02\x01\x00".to_vec();
    payload.extend(b"First line\x00");
    payload.extend(1_250_u32.to_be_bytes());
    payload.extend(b"\nSecond line\x00");
    payload.extend(2_620_u32.to_be_bytes());
    let file = mpeg_fixture(&[(b"SYLT", &payload)]);
    let id = FrameId::new("SYLT").unwrap();
    let Frame::Binary(frame) = file.id3v2().unwrap().get(&id).unwrap() else {
        panic!("Lofty must expose the SYLT binary payload");
    };
    let sylt = SynchronizedTextFrame::parse(&frame.data, frame.flags()).unwrap();
    assert_eq!(sylt.timestamp_format, TimestampFormat::MS);
    assert_eq!(sylt.content_type, SyncTextContentType::Lyrics);
    assert_eq!(
        sylt.content,
        [(1250, "First line".into()), (2620, "\nSecond line".into())]
    );
}

#[test]
fn lofty_reads_lrc_and_plain_uslt() {
    let file = mpeg_fixture(&[
        (b"USLT", b"\x03engtimed\x00[00:01.25] Hi"),
        (b"USLT", b"\x03engplain\x00A plain verse"),
    ]);
    let tag = file.id3v2().unwrap();
    let frames: Vec<_> = tag.unsync_text().collect();
    assert_eq!(frames.len(), 2);
    assert_eq!(
        parse(frames[0].content.as_bytes()).unwrap()[0].start_ms,
        1250
    );
    assert_eq!(frames[1].content, "A plain verse");
    assert_eq!(
        parse(frames[1].content.as_bytes()),
        Err(LrcError::NoTimedLyrics)
    );
}

#[test]
fn lofty_reads_flac_vorbis_lyrics() {
    let comment = b"LYRICS=[00:03.4] Vorbis line";
    let mut file = b"fLaC\x00\x00\x00\x22".to_vec();
    let mut stream_info = [0; 34];
    stream_info[..4].copy_from_slice(&[0x10, 0x00, 0x10, 0x00]);
    // 44.1 kHz stereo, 16-bit, 44100 samples.
    stream_info[10..18].copy_from_slice(&[0x0a, 0xc4, 0x42, 0xf0, 0, 0, 0xac, 0x44]);
    file.extend(stream_info);
    file.extend([0x84, 0, 0, (12 + comment.len()) as u8]);
    file.extend(0_u32.to_le_bytes()); // Empty vendor.
    file.extend(1_u32.to_le_bytes());
    file.extend((comment.len() as u32).to_le_bytes());
    file.extend(comment);
    let parsed = FlacFile::read_from(&mut Cursor::new(file), ParseOptions::new()).unwrap();
    let lyrics = parsed.vorbis_comments().unwrap().get("LYRICS").unwrap();
    assert_eq!(parse(lyrics.as_bytes()).unwrap()[0].start_ms, 3400);
}
