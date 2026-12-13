use std::sync::mpsc;
use std::task::Poll;
use std::time::Instant;

use windows::core::Result;
use windows::Graphics::Imaging::{
    BitmapAlphaMode, BitmapDecoder, BitmapInterpolationMode, BitmapPixelFormat, BitmapTransform,
    ColorManagementMode, ExifOrientationMode, PixelDataProvider,
};
use windows::Storage::Streams::IRandomAccessStreamWithContentType;
use windows_future::IAsyncOperation;

use super::{Metadata, Pending, Properties};

const SAMPLE_EDGE: u32 = 32;
const HUE_BUCKETS: usize = 24;

pub(super) struct Cover {
    pub track: Metadata,
    pub accent_color: Option<[u8; 3]>,
    pending: Option<Decode>,
}

enum Decode {
    Stream(Pending<IRandomAccessStreamWithContentType>),
    Decoder(Pending<BitmapDecoder>),
    Pixels(Pending<PixelDataProvider>),
}

impl Cover {
    pub fn open(
        track: Metadata,
        properties: &Properties,
        signal: &mpsc::SyncSender<()>,
    ) -> Option<Self> {
        let operation = properties.Thumbnail().ok()?.OpenReadAsync().ok()?;
        Some(Self {
            track,
            accent_color: None,
            pending: Pending::new(operation, signal).ok().map(Decode::Stream),
        })
    }

    pub fn deadline(&self) -> Option<Instant> {
        Some(match self.pending.as_ref()? {
            Decode::Stream(pending) => pending.deadline,
            Decode::Decoder(pending) => pending.deadline,
            Decode::Pixels(pending) => pending.deadline,
        })
    }

    pub fn advance(&mut self, signal: &mpsc::SyncSender<()>) {
        let Some(pending) = &self.pending else { return };
        self.pending = match pending {
            Decode::Stream(pending) => {
                let Poll::Ready(stream) = pending.poll() else {
                    return;
                };
                stream
                    .and_then(|stream| BitmapDecoder::CreateAsync(&stream).ok())
                    .and_then(|operation| Pending::new(operation, signal).ok())
                    .map(Decode::Decoder)
            }
            Decode::Decoder(pending) => {
                let Poll::Ready(decoder) = pending.poll() else {
                    return;
                };
                decoder
                    .and_then(|decoder| sample_pixels(&decoder).ok())
                    .and_then(|operation| Pending::new(operation, signal).ok())
                    .map(Decode::Pixels)
            }
            Decode::Pixels(pending) => {
                let Poll::Ready(pixels) = pending.poll() else {
                    return;
                };
                self.accent_color = pixels
                    .and_then(|pixels| pixels.DetachPixelData().ok())
                    .and_then(|rgba| dominant_accent(&rgba));
                None
            }
        };
    }
}

fn sample_pixels(decoder: &BitmapDecoder) -> Result<IAsyncOperation<PixelDataProvider>> {
    let width = decoder.PixelWidth()?;
    let height = decoder.PixelHeight()?;
    let scale = f64::from(SAMPLE_EDGE) / f64::from(width.max(height).max(SAMPLE_EDGE));
    let transform = BitmapTransform::new()?;
    transform.SetScaledWidth((f64::from(width) * scale).round().max(1.0) as u32)?;
    transform.SetScaledHeight((f64::from(height) * scale).round().max(1.0) as u32)?;
    transform.SetInterpolationMode(BitmapInterpolationMode::NearestNeighbor)?;
    decoder.GetPixelDataTransformedAsync(
        BitmapPixelFormat::Rgba8,
        BitmapAlphaMode::Straight,
        &transform,
        ExifOrientationMode::IgnoreExifOrientation,
        ColorManagementMode::ColorManageToSRgb,
    )
}

#[derive(Clone, Copy, Default)]
struct Bucket {
    rgb: [f64; 3],
    weight: f64,
}

fn dominant_accent(rgba: &[u8]) -> Option<[u8; 3]> {
    let mut buckets = [Bucket::default(); HUE_BUCKETS];
    let (pixels, _) = rgba.as_chunks::<4>();
    for pixel in pixels.iter().filter(|pixel| pixel[3] >= 128) {
        let rgb = [pixel[0], pixel[1], pixel[2]].map(|channel| f64::from(channel) / 255.0);
        let [hue, saturation, lightness] = rgb_to_hsl(rgb);
        if saturation < 0.25 || !(0.18..=0.85).contains(&lightness) {
            continue;
        }
        let index = (hue * HUE_BUCKETS as f64 / 360.0).round() as usize % HUE_BUCKETS;
        let bucket = &mut buckets[index];
        bucket.weight += saturation;
        for (sum, channel) in bucket.rgb.iter_mut().zip(rgb) {
            *sum += channel * saturation;
        }
    }
    let winner = buckets
        .into_iter()
        .max_by(|a, b| a.weight.total_cmp(&b.weight))?;
    if winner.weight == 0.0 {
        return None;
    }
    let [hue, saturation, lightness] = rgb_to_hsl(winner.rgb.map(|sum| sum / winner.weight));
    Some(hsl_to_rgb(
        hue,
        saturation.clamp(0.55, 0.92),
        lightness.clamp(0.60, 0.76),
    ))
}

fn rgb_to_hsl([red, green, blue]: [f64; 3]) -> [f64; 3] {
    let max = red.max(green).max(blue);
    let min = red.min(green).min(blue);
    let chroma = max - min;
    let lightness = (max + min) / 2.0;
    if chroma == 0.0 {
        return [0.0, 0.0, lightness];
    }
    let hue = if max == red {
        (green - blue) / chroma
    } else if max == green {
        (blue - red) / chroma + 2.0
    } else {
        (red - green) / chroma + 4.0
    };
    let saturation = chroma / (1.0 - (2.0 * lightness - 1.0).abs());
    [(hue * 60.0).rem_euclid(360.0), saturation, lightness]
}

fn hsl_to_rgb(hue: f64, saturation: f64, lightness: f64) -> [u8; 3] {
    let chroma = (1.0 - (2.0 * lightness - 1.0).abs()) * saturation;
    let base = lightness - chroma / 2.0;
    let sector = hue / 60.0;
    let adjacent = chroma * (1.0 - (sector.rem_euclid(2.0) - 1.0).abs());
    let rgb = match sector as u8 {
        0 => [chroma, adjacent, 0.0],
        1 => [adjacent, chroma, 0.0],
        2 => [0.0, chroma, adjacent],
        3 => [0.0, adjacent, chroma],
        4 => [adjacent, 0.0, chroma],
        _ => [chroma, 0.0, adjacent],
    };
    rgb.map(|channel| ((channel + base) * 255.0).round() as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winrt_decodes_and_downsamples_png_to_rgba() -> Result<()> {
        use windows::Graphics::Imaging::BitmapEncoder;
        use windows::Storage::Streams::InMemoryRandomAccessStream;
        use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};

        unsafe { RoInitialize(RO_INIT_MULTITHREADED) }?;
        let result = (|| -> Result<_> {
            let stream = InMemoryRandomAccessStream::new()?;
            let encoder =
                BitmapEncoder::CreateAsync(BitmapEncoder::PngEncoderId()?, &stream)?.join()?;
            encoder.SetPixelData(
                BitmapPixelFormat::Rgba8,
                BitmapAlphaMode::Straight,
                64,
                64,
                96.0,
                96.0,
                &[255, 0, 0, 255].repeat(64 * 64),
            )?;
            encoder.FlushAsync()?.join()?;
            stream.Seek(0)?;
            let decoder = BitmapDecoder::CreateAsync(&stream)?.join()?;
            let rgba = sample_pixels(&decoder)?.join()?.DetachPixelData()?;
            Ok((rgba.len(), dominant_accent(&rgba)))
        })();
        unsafe { RoUninitialize() };
        assert_eq!(result?, (32 * 32 * 4, Some([247, 59, 59])));
        Ok(())
    }

    #[test]
    fn vibrant_red_blue_and_green_win_over_gray_and_other_hues() {
        for channel in [0, 2, 1] {
            let mut dominant = [0, 0, 0, 255];
            dominant[channel] = 255;
            let mut other = [0, 0, 0, 255];
            other[(channel + 1) % 3] = 255;
            let cover = [dominant, [200, 200, 200, 255], other, dominant].concat();
            let mut expected = [59; 3];
            expected[channel] = 247;
            assert_eq!(dominant_accent(&cover), Some(expected));
        }
    }

    #[test]
    fn dark_vibrant_cover_is_lifted_to_readable_lightness() {
        assert_eq!(dominant_accent(&[0, 0, 102, 255]), Some([59, 59, 247]));
    }

    #[test]
    fn grayscale_and_transparent_pixels_do_not_produce_an_accent() {
        let cover = [[20, 20, 20, 255], [155, 155, 155, 255], [255, 0, 0, 0]].concat();
        assert_eq!(dominant_accent(&cover), None);
    }
}
