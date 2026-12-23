// [cheesecake] RainViewer frame index only; the browser fetches tiles itself
use crate::layer::*;
use crate::net::Net;
use serde_json::{json, Value};
use std::time::Duration;

pub struct Radar;

pub fn parse(v: &Value) -> Vec<Item> {
    let Some(host) = text(&v["host"]).filter(|h| h.starts_with("https://")) else {
        return Vec::new();
    };
    list(&v["radar"]["past"])
        .iter()
        .chain(list(&v["radar"]["nowcast"]))
        .filter_map(|f| {
            let time = num(&f["time"]).filter(|t| (0.0..4e9).contains(t))?;
            let path = text(&f["path"]).filter(|p| p.starts_with('/'))?;
            let meta = json!({"time": time, "host": host, "path": path, "source": "RainViewer (rainviewer.com)"});
            Some(Item::at(time as u32, f64::NAN, f64::NAN, meta))
        })
        .collect()
}

impl Layer for Radar {
    fn period(&self) -> Duration {
        Duration::from_secs(600)
    }

    fn fetch(&mut self, net: &Net, _: &View) -> Result<(f64, Vec<Item>), String> {
        let frames = parse(&json(&net.get("https://api.rainviewer.com/public/weather-maps.json", &[])?)?);
        if frames.is_empty() {
            return Err("unexpected payload".into());
        }
        Ok((now(), frames))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_fixture_and_bad_rows() {
        let v = serde_json::from_slice(include_bytes!("../../tests/fixtures/radar.json")).unwrap();
        assert!(!parse(&v).is_empty());
        let bad = json!({"host": "https://x", "radar": {"past": [null, {"time": -1, "path": "/a"}, {"time": 5, "path": 1}, {"time": 6, "path": "/b"}]}});
        assert_eq!(parse(&bad).len(), 1);
        assert!(parse(&json!({"host": 4})).is_empty());
    }
}
