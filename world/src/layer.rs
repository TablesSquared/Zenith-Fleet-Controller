// [cheesecake] layer contract, shared types and parse helpers
use crate::net::Net;
use serde_json::{Map, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Clone)]
pub struct Item {
    pub id: u32,
    pub lat: f32, // [cheesecake] NaN = meta only, no position
    pub lng: f32,
    pub alt_m: f32,
    pub heading: f32,
    pub speed: f32,
    pub meta: Value,
}

impl Item {
    pub fn at(id: u32, lat: f64, lng: f64, meta: Value) -> Self {
        Item { id, lat: lat as f32, lng: lng as f32, alt_m: f32::NAN, heading: f32::NAN, speed: 0.0, meta }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct View {
    pub lat: f64,
    pub lng: f64,
    pub radius_nm: f64,
}

impl Default for View {
    fn default() -> Self {
        View { lat: 1.35, lng: 103.82, radius_nm: 100.0 } // [cheesecake] Singapore until the UI says otherwise
    }
}

impl View {
    // [cheesecake] untrusted input
    pub fn parse(bytes: &[u8]) -> Option<View> {
        if bytes.len() > 1024 {
            return None;
        }
        let v: Value = serde_json::from_slice(bytes).ok()?;
        let lat = v.get("lat")?.as_f64()?;
        let lng = v.get("lng")?.as_f64()?;
        let r = v.get("radius_nm")?.as_f64()?;
        let ok = lat.is_finite() && lng.is_finite() && r.is_finite() && lat.abs() <= 90.0 && lng.abs() <= 180.0;
        ok.then(|| View { lat, lng, radius_nm: r.clamp(1.0, 5000.0) })
    }

    pub fn dist_km(&self, lat: f64, lng: f64) -> f64 {
        let (a, b) = (self.lat.to_radians(), lat.to_radians());
        let h = ((b - a) / 2.0).sin().powi(2) + a.cos() * b.cos() * ((lng - self.lng).to_radians() / 2.0).sin().powi(2);
        12742.0 * h.clamp(0.0, 1.0).sqrt().asin()
    }
}

pub trait Layer: Send {
    // [cheesecake] how often fetch is called; layers cache internally when the source is slower
    fn period(&self) -> Duration;
    // [cheesecake] returns (unix time of the data, items)
    fn fetch(&mut self, net: &Net, view: &View) -> Result<(f64, Vec<Item>), String>;
    // [cheesecake] 1 Hz positions between fetches (satellites)
    fn propagate(&mut self) -> Option<(f64, Vec<Item>)> {
        None
    }
    fn resend_s(&self) -> u64 {
        5
    }
    fn needs_key(&self) -> bool {
        false
    }
    // [cheesecake] (id, url) pairs the image queryable may serve
    fn images(&self) -> Option<Vec<(u32, String)>> {
        None
    }
}

pub fn encode(t: f64, items: &[Item]) -> Vec<u8> {
    let placed: Vec<&Item> = items.iter().filter(|i| i.lat.is_finite() && i.lng.is_finite()).collect();
    let mut out = Vec::with_capacity(16 + 24 * placed.len());
    out.extend(1u32.to_le_bytes());
    out.extend((placed.len() as u32).to_le_bytes());
    out.extend(t.to_le_bytes());
    for i in placed {
        out.extend(i.id.to_le_bytes());
        for f in [i.lat, i.lng, i.alt_m, i.heading, i.speed] {
            out.extend(f.to_le_bytes());
        }
    }
    out
}

pub fn meta_json(items: &[Item]) -> Vec<u8> {
    let map: Map<String, Value> = items.iter().map(|i| (i.id.to_string(), i.meta.clone())).collect();
    serde_json::to_vec(&map).unwrap_or_default()
}

pub fn now() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64())
}

// [cheesecake] FNV-1a, stable across runs
pub fn hash(s: &str) -> u32 {
    s.bytes().fold(0x811c9dc5, |h, b| (h ^ b as u32).wrapping_mul(0x01000193))
}

// [cheesecake] number or numeric string, finite only
pub fn num(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str()?.trim().parse().ok()).filter(|n| n.is_finite())
}

pub fn text(v: &Value) -> Option<&str> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty())
}

pub fn coords(lat: &Value, lng: &Value) -> Option<(f64, f64)> {
    let (a, b) = (num(lat)?, num(lng)?);
    (a.abs() <= 90.0 && b.abs() <= 180.0).then_some((a, b))
}

pub fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}

pub fn json(bytes: &[u8]) -> Result<Value, String> {
    serde_json::from_slice(bytes).map_err(|_| "bad JSON from source".into())
}
