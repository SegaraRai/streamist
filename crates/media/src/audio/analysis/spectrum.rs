//! Long-term 1D frequency spectrum and effective cutoff estimate, measured on the decoded source
//! before downmixing and resampling so hi-res bandwidth above 24 kHz is preserved.

use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use super::{base64, round};

/// Number of linearly spaced frequency bands from 0 Hz to Nyquist (`sample_rate / 2`).
pub const SPECTRUM_BINS: usize = 96;
/// Minimum level represented by byte 0 in `mean` / `p95` (dBFS).
pub const SPECTRUM_FLOOR_DB: f64 = -120.0;
/// Maximum level represented by byte 255 in `mean` / `p95` (dBFS).
pub const SPECTRUM_CEIL_DB: f64 = 0.0;

/// Frames quieter than this RMS level are skipped so leading/trailing silence does not skew averages.
const ACTIVE_FRAME_RMS_SQ: f64 = 1e-7; // -70 dBFS
/// 1-dB histogram slots covering -127..=0 dBFS for exact O(1)-memory percentile computation.
const DB_HIST_SLOTS: usize = 128;

const FFT_SIZE: usize = 4096;
const HOP_SIZE: usize = 2048;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Spectrum {
    /// Number of linearly spaced bands across `0..=nyquist_hz`.
    pub bins: u16,
    /// Upper frequency bound of the spectrum (`sample_rate / 2`).
    pub nyquist_hz: u32,
    /// Base64 of `bins` bytes (`0` = <= -120 dBFS, `255` = 0 dBFS): time-averaged power per band.
    pub mean: String,
    /// Base64 of `bins` bytes: 95th-percentile frame power per band across active frames.
    pub p95: String,
    /// Highest frequency band with sustained energy above noise floor, in Hz.
    pub effective_cutoff_hz: Option<u32>,
    /// Frequency below which 99% of cumulative linear mean spectral energy lies, in Hz.
    pub rolloff_99_hz: Option<u32>,
    /// Level drop (dB) across `effective_cutoff_hz` when below Nyquist; large values indicate a
    /// brickwall low-pass shelf rather than a gentle acoustic roll-off.
    pub shelf_drop_db: Option<f64>,
}

pub(super) struct SpectrumAnalyzer {
    sample_rate: u32,
    window: Vec<f64>,
    ring: Vec<f64>,
    buffered: usize,
    active_frames: u64,
    sum_power: [f64; SPECTRUM_BINS],
    db_hist: Box<[[u32; DB_HIST_SLOTS]; SPECTRUM_BINS]>,
    re: Vec<f64>,
    im: Vec<f64>,
}

impl SpectrumAnalyzer {
    pub fn new(sample_rate: u32) -> Self {
        let mut window = Vec::with_capacity(FFT_SIZE);
        for n in 0..FFT_SIZE {
            let w = 0.5 * (1.0 - (2.0 * PI * n as f64 / FFT_SIZE as f64).cos());
            window.push(w);
        }
        Self {
            sample_rate,
            window,
            ring: vec![0.0; FFT_SIZE],
            buffered: 0,
            active_frames: 0,
            sum_power: [0.0; SPECTRUM_BINS],
            db_hist: Box::new([[0u32; DB_HIST_SLOTS]; SPECTRUM_BINS]),
            re: vec![0.0; FFT_SIZE],
            im: vec![0.0; FFT_SIZE],
        }
    }

    /// Feed mono-averaged source samples.
    pub fn push_mono(&mut self, mono: f64) {
        self.ring[self.buffered] = mono;
        self.buffered += 1;
        if self.buffered == FFT_SIZE {
            self.process_frame();
            self.ring.copy_within(HOP_SIZE..FFT_SIZE, 0);
            self.buffered = FFT_SIZE - HOP_SIZE;
        }
    }

    fn process_frame(&mut self) {
        let mut energy = 0.0;
        for &s in &self.ring {
            energy += s * s;
        }
        if energy / (FFT_SIZE as f64) < ACTIVE_FRAME_RMS_SQ {
            return;
        }

        // Hann coherent gain = FFT_SIZE / 2; for single-sided spectrum (bins 1..N/2), scale by 4 / N.
        let norm = 4.0 / FFT_SIZE as f64;
        for i in 0..FFT_SIZE {
            self.re[i] = self.ring[i] * self.window[i];
            self.im[i] = 0.0;
        }
        fft_in_place(&mut self.re, &mut self.im);

        let half = FFT_SIZE / 2;
        let norm_sq = norm * norm;
        let mut band_peak = [0.0_f64; SPECTRUM_BINS];
        for bin in 1..=half {
            let p = (self.re[bin] * self.re[bin] + self.im[bin] * self.im[bin]) * norm_sq;
            let band = ((bin * SPECTRUM_BINS) / (half + 1)).min(SPECTRUM_BINS - 1);
            if p > band_peak[band] {
                band_peak[band] = p;
            }
        }

        self.active_frames += 1;
        for band in 0..SPECTRUM_BINS {
            let p = band_peak[band];
            self.sum_power[band] += p;
            let db = if p > 1e-13 { 10.0 * p.log10() } else { -127.0 };
            let slot = (db.round() as i32 + 127).clamp(0, (DB_HIST_SLOTS - 1) as i32) as usize;
            self.db_hist[band][slot] += 1;
        }
    }

    pub fn finish(mut self) -> Spectrum {
        // If the track was shorter than one full FFT window, zero-pad and analyze what we have.
        if self.active_frames == 0 && self.buffered > 0 {
            self.ring[self.buffered..].fill(0.0);
            self.process_frame();
        }

        let nyquist_hz = self.sample_rate / 2;
        if self.active_frames == 0 || nyquist_hz == 0 {
            let zeros = vec![0u8; SPECTRUM_BINS];
            let encoded = base64(&zeros);
            return Spectrum {
                bins: SPECTRUM_BINS as u16,
                nyquist_hz,
                mean: encoded.clone(),
                p95: encoded,
                effective_cutoff_hz: None,
                rolloff_99_hz: None,
                shelf_drop_db: None,
            };
        }

        let frames = self.active_frames as f64;
        let p95_target = ((self.active_frames as f64 * 0.95).ceil() as u64).max(1);

        let mut mean_db = [SPECTRUM_FLOOR_DB; SPECTRUM_BINS];
        let mut p95_db = [SPECTRUM_FLOOR_DB; SPECTRUM_BINS];
        let mut mean_bytes = [0u8; SPECTRUM_BINS];
        let mut p95_bytes = [0u8; SPECTRUM_BINS];

        for band in 0..SPECTRUM_BINS {
            let avg_p = self.sum_power[band] / frames;
            let m_db = if avg_p > 1e-13 {
                10.0 * avg_p.log10()
            } else {
                SPECTRUM_FLOOR_DB
            };
            mean_db[band] = m_db;
            mean_bytes[band] = quantize_db(m_db);

            let mut acc = 0u64;
            let mut p_db = SPECTRUM_FLOOR_DB;
            for (slot, &count) in self.db_hist[band].iter().enumerate() {
                acc += u64::from(count);
                if acc >= p95_target {
                    p_db = slot as f64 - 127.0;
                    break;
                }
            }
            p95_db[band] = p_db;
            p95_bytes[band] = quantize_db(p_db);
        }

        let band_hz = |band: usize| -> f64 {
            ((band as f64 + 0.5) / SPECTRUM_BINS as f64) * f64::from(nyquist_hz)
        };

        // 99% cumulative linear mean spectral energy roll-off.
        let total_energy: f64 = self.sum_power.iter().sum();
        let rolloff_99_hz = if total_energy > 0.0 {
            let target = total_energy * 0.99;
            let mut acc = 0.0;
            let mut found = nyquist_hz;
            for (band, &p) in self.sum_power.iter().enumerate() {
                acc += p;
                if acc >= target {
                    found = round_hz(band_hz(band), nyquist_hz);
                    break;
                }
            }
            Some(found)
        } else {
            None
        };

        // Mid-band reference level (1 kHz .. 6 kHz) for adaptive cutoff threshold.
        let mut mid_levels: Vec<f64> = (0..SPECTRUM_BINS)
            .filter(|&b| {
                let hz = band_hz(b);
                (1_000.0..=6_000.0).contains(&hz)
            })
            .map(|b| p95_db[b])
            .collect();
        let ref_db = if mid_levels.is_empty() {
            p95_db.iter().copied().fold(SPECTRUM_FLOOR_DB, f64::max)
        } else {
            mid_levels.sort_by(f64::total_cmp);
            mid_levels[mid_levels.len() / 2]
        };
        let threshold_db = (ref_db - 45.0).max(-90.0);

        // Scan downward from Nyquist to locate the highest sustained active band.
        let cutoff_band = (0..SPECTRUM_BINS)
            .rev()
            .find(|&b| p95_db[b] >= threshold_db);
        let (effective_cutoff_hz, shelf_drop_db) = match cutoff_band {
            Some(band) => {
                let hz = round_hz(band_hz(band), nyquist_hz);
                let drop = if band_hz(band) >= f64::from(nyquist_hz) * 0.94 {
                    0.0
                } else {
                    // Compare median level in the ~1.5 kHz below vs ~1.5 kHz above the cutoff.
                    let span = ((1_500.0 / f64::from(nyquist_hz)) * SPECTRUM_BINS as f64)
                        .round()
                        .max(2.0) as usize;
                    let below_start = band.saturating_sub(span);
                    let above_end = (band + 1 + span).min(SPECTRUM_BINS);
                    let below = p95_db[below_start..=band]
                        .iter()
                        .copied()
                        .fold(SPECTRUM_FLOOR_DB, f64::max);
                    let above = if band + 1 < above_end {
                        median(&p95_db[band + 1..above_end])
                    } else {
                        SPECTRUM_FLOOR_DB
                    };
                    round((below - above).max(0.0))
                };
                (Some(hz), Some(drop))
            }
            None => (None, None),
        };

        Spectrum {
            bins: SPECTRUM_BINS as u16,
            nyquist_hz,
            mean: base64(&mean_bytes),
            p95: base64(&p95_bytes),
            effective_cutoff_hz,
            rolloff_99_hz,
            shelf_drop_db,
        }
    }
}

fn quantize_db(db: f64) -> u8 {
    let normalized = (db - SPECTRUM_FLOOR_DB) / (SPECTRUM_CEIL_DB - SPECTRUM_FLOOR_DB);
    (normalized.clamp(0.0, 1.0) * 255.0).round() as u8
}

fn round_hz(hz: f64, nyquist_hz: u32) -> u32 {
    (((hz / 10.0).round() as u32) * 10).min(nyquist_hz)
}

fn median(values: &[f64]) -> f64 {
    if values.is_empty() {
        return SPECTRUM_FLOOR_DB;
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    sorted[sorted.len() / 2]
}

/// Iterative radix-2 Cooley-Tukey FFT in place (`re.len() == im.len()`, power of two).
fn fft_in_place(re: &mut [f64], im: &mut [f64]) {
    let n = re.len();
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }

    let mut len = 2usize;
    while len <= n {
        let half = len / 2;
        let angle = -2.0 * PI / len as f64;
        let wlen_re = angle.cos();
        let wlen_im = angle.sin();
        for start in (0..n).step_by(len) {
            let mut w_re = 1.0;
            let mut w_im = 0.0;
            for k in 0..half {
                let u_re = re[start + k];
                let u_im = im[start + k];
                let v_re = re[start + k + half] * w_re - im[start + k + half] * w_im;
                let v_im = re[start + k + half] * w_im + im[start + k + half] * w_re;
                re[start + k] = u_re + v_re;
                im[start + k] = u_im + v_im;
                re[start + k + half] = u_re - v_re;
                im[start + k + half] = u_im - v_im;
                let next_re = w_re * wlen_re - w_im * wlen_im;
                let next_im = w_re * wlen_im + w_im * wlen_re;
                w_re = next_re;
                w_im = next_im;
            }
        }
        len <<= 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_brickwall_cutoff_and_large_shelf_drop() {
        let rate = 44_100u32;
        let mut analyzer = SpectrumAnalyzer::new(rate);
        // Synthesize multi-tone signal spanning 1 kHz .. 15.5 kHz, completely silent above 16 kHz.
        let freqs = [1_000.0, 3_000.0, 6_000.0, 10_000.0, 13_000.0, 15_500.0];
        for n in 0..(FFT_SIZE * 4) {
            let t = n as f64 / f64::from(rate);
            let sample: f64 = freqs.iter().map(|&f| (2.0 * PI * f * t).sin() * 0.1).sum();
            analyzer.push_mono(sample);
        }
        let spectrum = analyzer.finish();
        assert_eq!(spectrum.bins, SPECTRUM_BINS as u16);
        assert_eq!(spectrum.nyquist_hz, 22_050);
        let cutoff = spectrum.effective_cutoff_hz.expect("cutoff detected");
        assert!(
            (15_000..=16_500).contains(&cutoff),
            "expected cutoff near 15.5 kHz, got {cutoff}"
        );
        let drop = spectrum.shelf_drop_db.expect("shelf drop measured");
        assert!(drop > 25.0, "expected sharp brickwall drop, got {drop} dB");
    }

    #[test]
    fn recognizes_full_bandwidth_signal_up_to_nyquist() {
        let rate = 48_000u32;
        let mut analyzer = SpectrumAnalyzer::new(rate);
        // Deterministic pseudo-white noise spanning 0 .. 24 kHz.
        let mut state = 0x1234_5678_u64;
        for _ in 0..(FFT_SIZE * 4) {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1);
            let white = ((state >> 33) as f64 / (1u64 << 31) as f64) * 2.0 - 1.0;
            analyzer.push_mono(white * 0.25);
        }
        let spectrum = analyzer.finish();
        let cutoff = spectrum.effective_cutoff_hz.expect("cutoff detected");
        assert!(cutoff >= 22_500, "expected full bandwidth, got {cutoff}");
        assert_eq!(spectrum.shelf_drop_db, Some(0.0));
    }

    #[test]
    fn returns_none_metrics_for_pure_silence() {
        let mut analyzer = SpectrumAnalyzer::new(44_100);
        for _ in 0..(FFT_SIZE * 2) {
            analyzer.push_mono(0.0);
        }
        let spectrum = analyzer.finish();
        assert_eq!(spectrum.effective_cutoff_hz, None);
        assert_eq!(spectrum.rolloff_99_hz, None);
        assert_eq!(spectrum.shelf_drop_db, None);
    }
}
