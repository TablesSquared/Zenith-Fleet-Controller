// [cheesecake] Mike McCants' amateur visual-observation element sets (mmccants.org), zipped TLE
use super::satellites::{positions, sat, Sat};
use crate::layer::*;
use crate::net::Net;
use std::time::Duration;

const MAX_TLE: usize = 8 * 1024 * 1024;
const MAX_AGE_YEARS: f64 = 30.0 / 365.25;

// [cheesecake] one named entry out of a zip, via the central directory
pub fn unzip(zip: &[u8], name: &str) -> Option<Vec<u8>> {
    let le = |at: usize, n: usize| -> Option<usize> {
        Some(zip.get(at..at + n)?.iter().rev().fold(0, |v, &b| v << 8 | b as usize))
    };
    let end = (0..zip.len().checked_sub(21)?).rev().find(|&i| zip[i..].starts_with(b"PK\x05\x06"))?;
    let mut at = le(end + 16, 4)?;
    for _ in 0..le(end + 10, 2)? {
        let (method, size, name_len) = (le(at + 10, 2)?, le(at + 20, 4)?, le(at + 28, 2)?);
        if zip.get(at + 46..at + 46 + name_len)? == name.as_bytes() {
            let local = le(at + 42, 4)?;
            let start = local + 30 + le(local + 26, 2)? + le(local + 28, 2)?;
            let data = zip.get(start..start.checked_add(size)?)?;
            return match method {
                0 => Some(data.to_vec()),
                8 => miniz_oxide::inflate::decompress_to_vec_with_limit(data, MAX_TLE).ok(),
                _ => None,
            };
        }
        at += 46 + name_len + le(at + 30, 2)? + le(at + 32, 2)?;
    }
    None
}

pub fn parse_tle(body: &str) -> Vec<(f64, Sat)> {
    let lines: Vec<&str> = body.lines().map(str::trim_end).collect();
    lines
        .windows(3)
        .filter(|w| w[1].starts_with("1 ") && w[2].starts_with("2 "))
        .filter_map(|w| {
            let e = sgp4::Elements::from_tle(Some(w[0].trim().to_string()), w[1].as_bytes(), w[2].as_bytes()).ok()?;
            Some((e.epoch(), sat(&e, "classified", "Amateur Optical Tracking (SeeSat-L), mmccants.org")?))
        })
        .collect()
}

#[derive(Default)]
pub struct Classified {
    sats: Vec<Sat>,
    loaded: f64,
}

impl Layer for Classified {
    fn period(&self) -> Duration {
        Duration::from_secs(60)
    }

    fn fetch(&mut self, net: &Net, _: &View) -> Result<(f64, Vec<Item>), String> {
        if self.sats.is_empty() || now() - self.loaded > 600.0 {
            let now_years = (now() - 946_728_000.0) / (365.25 * 86400.0);
            let mut all = Vec::new();
            let mut error = None;
            for file in ["classfd", "inttles"] {
                let url = format!("https://www.mmccants.org/tles/{file}.zip");
                let entry = format!("{file}.tle");
                let good = |b: &[u8]| unzip(b, &entry).is_some();
                match net.cached(&format!("{file}.zip"), Duration::from_secs(24 * 3600), &url, &[], good) {
                    Ok((_, b)) => {
                        let tle = unzip(&b, &entry).unwrap_or_default();
                        all.extend(parse_tle(&String::from_utf8_lossy(&tle)));
                    }
                    Err(e) => error = Some(e),
                }
            }
            // [cheesecake] newest set per object, nothing older than 30 days
            all.retain(|(epoch, _)| now_years - epoch < MAX_AGE_YEARS);
            all.sort_by(|a, b| b.0.total_cmp(&a.0));
            let mut seen = std::collections::HashSet::new();
            self.sats = all.into_iter().map(|(_, s)| s).filter(|s| seen.insert(s.id())).collect();
            if self.sats.is_empty() {
                return Err(error.unwrap_or_else(|| "no current element sets".into()));
            }
            self.loaded = now();
        }
        let t = now();
        Ok((t, positions(&self.sats, t)))
    }

    fn resend_s(&self) -> u64 {
        1
    }

    fn propagate(&mut self) -> Option<(f64, Vec<Item>)> {
        let t = now();
        (!self.sats.is_empty()).then(|| (t, positions(&self.sats, t)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_zip_and_junk() {
        let tle = unzip(include_bytes!("../../tests/fixtures/classfd.zip"), "classfd.tle").expect("entry");
        assert!(!parse_tle(&String::from_utf8_lossy(&tle)).is_empty());
        assert!(unzip(b"PK\x05\x06 not a zip at all, really", "classfd.tle").is_none());
        assert!(unzip(b"", "x").is_none());
        assert!(parse_tle("a\n1 junk\n2 junk\n").is_empty());
    }
}
