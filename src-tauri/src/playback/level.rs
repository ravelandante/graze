const LIMIT_DB: f32 = -1.0;
const LOOKAHEAD_SECONDS: f64 = 0.0015;
const RELEASE_SECONDS: f64 = 0.1;
/// Matches the Web Audio chain this replaces, so gain changes glide without a click.
const GAIN_SECONDS: f64 = 0.02;

/// Level-match gain followed by a linked look-ahead limiter.
///
/// The limiter holds the lowest gain any frame in the look-ahead window needs,
/// then averages that over the same window. Every value averaged when a peak
/// leaves the delay line is at most the gain that peak needs, so the output
/// never exceeds the limit, and the average turns each reduction into a ramp.
pub struct Level {
    channels: usize,
    lookahead: usize,
    limit: f32,
    limiting: bool,
    target_gain: f32,
    gain: f32,
    gain_coefficient: f32,
    release_coefficient: f32,
    /// Interleaved frames, `lookahead + 1` long.
    delay: Vec<f32>,
    /// The gain each frame in the window needs.
    required: Vec<f32>,
    held: Vec<f32>,
    held_sum: f64,
    envelope: f32,
    position: usize,
    gain_db: Option<f32>,
}

impl Level {
    pub fn new(channels: usize, sample_rate: u32) -> Self {
        let rate = f64::from(sample_rate);
        let lookahead = (LOOKAHEAD_SECONDS * rate).round() as usize;
        let window = lookahead + 1;
        Self {
            channels,
            lookahead,
            limit: 10_f32.powf(LIMIT_DB / 20.0),
            limiting: false,
            target_gain: 1.0,
            gain: 1.0,
            gain_coefficient: (1.0 - (-1.0 / (GAIN_SECONDS * rate)).exp()) as f32,
            release_coefficient: (1.0 - (-1.0 / (RELEASE_SECONDS * rate)).exp()) as f32,
            delay: vec![0.0; window * channels],
            required: vec![1.0; window],
            held: vec![1.0; window],
            held_sum: window as f64,
            envelope: 1.0,
            position: 0,
            gain_db: None,
        }
    }

    /// How many frames late the output is.
    pub fn lookahead_frames(&self) -> usize {
        self.lookahead
    }

    /// `None` plays at the true level without limiting.
    pub fn set_gain(&mut self, db: Option<f32>) {
        if db == self.gain_db {
            return;
        }
        self.gain_db = db;
        self.limiting = db.is_some();
        self.target_gain = db.map_or(1.0, |db| 10_f32.powf(db / 20.0));
    }

    /// Clears the delay line, for a seek or a new recording.
    pub fn reset(&mut self) {
        self.delay.fill(0.0);
        self.required.fill(1.0);
        self.held.fill(1.0);
        self.held_sum = self.held.len() as f64;
        self.envelope = 1.0;
        self.gain = self.target_gain;
    }

    /// Takes one frame and returns the frame from `lookahead` frames earlier.
    pub fn process(&mut self, input: &[f32], output: &mut [f32]) {
        self.gain += (self.target_gain - self.gain) * self.gain_coefficient;
        let window = self.lookahead + 1;
        let slot = self.position * self.channels;
        let mut peak = 0_f32;
        for (stored, &sample) in self.delay[slot..slot + self.channels].iter_mut().zip(input) {
            *stored = sample * self.gain;
            peak = peak.max(stored.abs());
        }
        self.required[self.position] = if self.limiting && peak > self.limit {
            self.limit / peak
        } else {
            1.0
        };
        let hold = self.required.iter().copied().fold(1.0, f32::min);
        self.envelope = if hold < self.envelope {
            hold
        } else {
            self.envelope + (hold - self.envelope) * self.release_coefficient
        };
        self.held_sum += f64::from(self.envelope) - f64::from(self.held[self.position]);
        self.held[self.position] = self.envelope;
        let gain = (self.held_sum / window as f64) as f32;

        self.position = (self.position + 1) % window;
        let oldest = self.position * self.channels;
        for (out, &sample) in output
            .iter_mut()
            .zip(&self.delay[oldest..oldest + self.channels])
        {
            *out = sample * gain;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;

    fn sine(db: f32, seconds: f32) -> Vec<f32> {
        let amplitude = 10_f32.powf(db / 20.0);
        (0..(seconds * RATE as f32) as usize)
            .map(|i| amplitude * (i as f32 * 997.0 * std::f32::consts::TAU / RATE as f32).sin())
            .collect()
    }

    fn play(gain_db: Option<f32>, input: &[f32]) -> Vec<f32> {
        let mut level = Level::new(1, RATE);
        level.set_gain(gain_db);
        level.reset();
        let mut out = [0.0];
        input
            .iter()
            .map(|&sample| {
                level.process(&[sample], &mut out);
                out[0]
            })
            .collect()
    }

    fn peak_db(samples: &[f32]) -> f32 {
        20.0 * samples
            .iter()
            .fold(0_f32, |peak, s| peak.max(s.abs()))
            .log10()
    }

    #[test]
    fn applies_the_gain_exactly_below_the_limit() {
        let input = sine(-20.0, 1.0);
        for gain in [-20.0, 12.0, -6.0] {
            let out = play(Some(gain), &input);
            let peak = peak_db(&out[RATE as usize / 2..]);
            assert!((peak - (-20.0 + gain)).abs() < 0.01, "{gain}: {peak}");
        }
    }

    #[test]
    fn holds_a_boosted_sine_under_the_limit() {
        let out = play(Some(5.0), &sine(0.0, 1.0));
        assert!(peak_db(&out) <= LIMIT_DB + 1e-4, "{}", peak_db(&out));
        // The limiter holds the level just under the limit rather than pumping.
        assert!(peak_db(&out[RATE as usize / 2..]) > LIMIT_DB - 0.1);
    }

    #[test]
    fn holds_a_single_sample_click_under_the_limit() {
        let mut input = vec![0.0; RATE as usize / 10];
        input[1_000] = 1.0;
        let out = play(Some(5.0), &input);
        assert!(peak_db(&out) <= LIMIT_DB + 1e-4, "{}", peak_db(&out));
    }

    #[test]
    fn plays_the_true_level_when_off() {
        let input = sine(-0.5, 0.1);
        let out = play(None, &input);
        let lookahead = Level::new(1, RATE).lookahead_frames();
        assert_eq!(&out[lookahead..], &input[..input.len() - lookahead]);
    }

    #[test]
    fn glides_to_a_new_gain() {
        let mut level = Level::new(1, RATE);
        level.set_gain(Some(0.0));
        level.reset();
        let mut out = [0.0];
        level.set_gain(Some(-6.0));
        let mut first = 0.0;
        for i in 0..RATE / 2 {
            level.process(&[0.1], &mut out);
            if i == 100 {
                first = out[0];
            }
        }
        assert!(first > 0.09, "{first}");
        assert!((20.0 * (out[0] / 0.1).log10() - -6.0).abs() < 0.01);
    }
}
