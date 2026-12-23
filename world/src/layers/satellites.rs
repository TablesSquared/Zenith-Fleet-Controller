// [cheesecake] CelesTrak GP JSON, SGP4 here, TEME to WGS84 geodetic
use crate::layer::*;
use crate::net::Net;
use serde_json::{json, Value};
use std::time::Duration;

const J2000_UNIX: f64 = 946_728_000.0;
const YEAR_S: f64 = 365.25 * 86400.0;

pub struct Sat {
    id: u32,
    epoch: f64, // [cheesecake] Julian years since J2000
    constants: sgp4::Constants,
    meta: Value,
}

impl Sat {
    pub fn id(&self) -> u32 {
        self.id
    }
}

pub fn sat(e: &sgp4::Elements, group: &str, source: &str) -> Option<Sat> {
    let id = u32::try_from(e.norad_id).ok()?;
    let name = e.object_name.clone().unwrap_or_else(|| id.to_string());
    Some(Sat {
        id,
        epoch: e.epoch(),
        constants: sgp4::Constants::from_elements(e).ok()?,
        meta: json!({"name": name.trim(), "norad": id, "group": group, "estimated": true, "source": source}),
    })
}

// [cheesecake] rotate TEME by GMST (IAU 1982); polar motion and UT1-UTC ignored
pub fn teme_to_ecef(r: [f64; 3], gmst: f64) -> [f64; 3] {
    let (s, c) = gmst.sin_cos();
    [c * r[0] + s * r[1], -s * r[0] + c * r[1], r[2]]
}

// [cheesecake] WGS84; returns degrees, degrees, km
pub fn geodetic(r: [f64; 3]) -> (f64, f64, f64) {
    const A: f64 = 6378.137;
    const E2: f64 = 0.006_694_379_990_14;
    let p = r[0].hypot(r[1]);
    let mut lat = r[2].atan2(p * (1.0 - E2));
    for _ in 0..5 {
        let n = A / (1.0 - E2 * lat.sin().powi(2)).sqrt();
        lat = (r[2] + E2 * n * lat.sin()).atan2(p);
    }
    let (s, c) = lat.sin_cos();
    let h = p * c + r[2] * s - A * (1.0 - E2 * s * s).sqrt();
    (lat.to_degrees(), r[1].atan2(r[0]).to_degrees(), h)
}

fn locate(s: &Sat, unix: f64) -> Option<(f64, f64, f64, f64)> {
    let years = (unix - J2000_UNIX) / YEAR_S;
    let p = s.constants.propagate(sgp4::MinutesSinceEpoch((years - s.epoch) * YEAR_S / 60.0)).ok()?;
    let gmst = sgp4::iau_epoch_to_sidereal_time(years);
    let (lat, lng, alt) = geodetic(teme_to_ecef(p.position, gmst));
    let v = p.velocity;
    let speed = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    (lat.is_finite() && lng.is_finite() && alt > 0.0).then_some((lat, lng, alt, speed))
}

pub fn positions(sats: &[Sat], unix: f64) -> Vec<Item> {
    sats.iter()
        .filter_map(|s| {
            let (lat, lng, alt, speed) = locate(s, unix)?;
            let mut item = Item::at(s.id, lat, lng, s.meta.clone());
            item.alt_m = (alt * 1000.0) as f32;
            item.speed = (speed * 1000.0) as f32;
            // [cheesecake] heading of the ground track over the next second
            if let Some((lat2, lng2, ..)) = locate(s, unix + 1.0) {
                let (a, b, d) = (lat.to_radians(), lat2.to_radians(), (lng2 - lng).to_radians());
                let y = d.sin() * b.cos();
                let x = a.cos() * b.sin() - a.sin() * b.cos() * d.cos();
                item.heading = y.atan2(x).to_degrees().rem_euclid(360.0) as f32;
            }
            Some(item)
        })
        .collect()
}

pub fn parse_omm(v: &Value, group: &str) -> Vec<Sat> {
    list(v)
        .iter()
        .filter_map(|row| {
            let e: sgp4::Elements = serde_json::from_value(row.clone()).ok()?;
            sat(&e, group, "CelesTrak (celestrak.org), Dr. T.S. Kelso")
        })
        .collect()
}

pub struct Satellites {
    groups: &'static [&'static str],
    sats: Vec<Sat>,
    loaded: f64,
}

impl Satellites {
    pub fn new(groups: &'static [&'static str]) -> Self {
        Satellites { groups, sats: Vec::new(), loaded: 0.0 }
    }
}

impl Layer for Satellites {
    fn period(&self) -> Duration {
        Duration::from_secs(60)
    }

    fn fetch(&mut self, net: &Net, _: &View) -> Result<(f64, Vec<Item>), String> {
        // [cheesecake] re-read the elements only every 10 min
        if self.sats.is_empty() || now() - self.loaded > 600.0 {
            let mut sats = Vec::new();
            let mut error = None;
            for group in self.groups {
                let url = format!("https://celestrak.org/NORAD/elements/gp.php?GROUP={group}&FORMAT=json");
                let file = format!("celestrak-{group}.json");
                let good = |b: &[u8]| json(b).is_ok_and(|v| !parse_omm(&v, group).is_empty());
                match net.cached(&file, Duration::from_secs(6 * 3600), &url, &[], good).and_then(|(_, b)| json(&b)) {
                    Ok(v) => sats.extend(parse_omm(&v, group)),
                    Err(e) => {
                        error.get_or_insert(e);
                    }
                }
            }
            if sats.is_empty() {
                return Err(error.unwrap_or_else(|| "no element sets".into()));
            }
            sats.sort_by_key(|s| s.id);
            sats.dedup_by_key(|s| s.id); // [cheesecake] groups overlap
            self.sats = sats;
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

    fn distance(a: [f64; 3], b: [f64; 3]) -> f64 {
        a.iter().zip(b).map(|(x, y)| (x - y) * (x - y)).sum::<f64>().sqrt()
    }

    // [cheesecake] Vallado, Fundamentals of Astrodynamics, example 3-15 (TEME to ITRF, 2004-04-06 07:51:28.386009 UTC)
    #[test]
    fn teme_to_itrf_reference() {
        let teme = [5094.18016210, 6127.64465950, 6380.34453270];
        let itrf = [-1033.4793830, 7901.2952754, 6380.3565958];
        let unix = 1_081_237_888.386_009;
        let error_at = |dut1: f64| {
            let gmst = sgp4::iau_epoch_to_sidereal_time((unix + dut1 - J2000_UNIX) / YEAR_S);
            distance(teme_to_ecef(teme, gmst), itrf)
        };
        let (as_shipped, with_ut1) = (error_at(0.0), error_at(-0.4399619));
        println!("TEME->ITRF error: {:.1} m with UTC, {:.1} m with UT1", as_shipped * 1000.0, with_ut1 * 1000.0);
        assert!(as_shipped < 0.5 && with_ut1 < 0.05);
    }

    // [cheesecake] Vallado example 3-3 (ECEF to geodetic)
    #[test]
    fn geodetic_reference() {
        let (lat, lng, alt) = geodetic([6524.834, 6862.875, 6448.296]);
        println!("geodetic: {lat:.6} {lng:.6} {alt:.3} km");
        assert!((lat - 34.352496).abs() < 1e-5 && (lng - 46.4464).abs() < 1e-4 && (alt - 5085.22).abs() < 0.01);
    }

    #[test]
    fn real_fixture_and_bad_rows() {
        let mut v: Value = serde_json::from_slice(include_bytes!("../../tests/fixtures/celestrak.json")).unwrap();
        let n = parse_omm(&v, "stations").len();
        assert!(n > 0);
        v.as_array_mut().unwrap().extend([Value::Null, json!({"NORAD_CAT_ID": "x"})]);
        let sats = parse_omm(&v, "stations");
        assert_eq!(sats.len(), n);
        // [cheesecake] at its own epoch every station is in low orbit
        let items = positions(&sats[..1], J2000_UNIX + sats[0].epoch * YEAR_S);
        assert!((300_000.0..500_000.0).contains(&items[0].alt_m));
    }
}
