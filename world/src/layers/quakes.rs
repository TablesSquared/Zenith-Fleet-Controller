// [cheesecake] USGS M2.5+ past day
use crate::layer::*;
use crate::net::Net;
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Default)]
pub struct Quakes {
    held: (f64, Vec<Item>),
}

pub fn parse(v: &Value) -> Vec<Item> {
    list(&v["features"])
        .iter()
        .filter_map(|f| {
            let (p, c) = (&f["properties"], &f["geometry"]["coordinates"]);
            if p["type"].as_str().is_some_and(|t| t != "earthquake") {
                return None;
            }
            let (lat, lng) = coords(&c[1], &c[0])?;
            let mag = num(&p["mag"]).filter(|m| (2.5..=10.0).contains(m))?;
            let id = text(&f["id"])?;
            let place = text(&p["place"]);
            let mut item = Item::at(
                hash(id),
                lat,
                lng,
                json!({"name": format!("M{mag:.1} {}", place.unwrap_or("")), "mag": mag, "place": place,
                    "depth_km": num(&c[2]), "time": num(&p["time"]).map(|t| t / 1000.0),
                    "url": text(&p["url"]), "source": "U.S. Geological Survey"}),
            );
            item.alt_m = num(&c[2]).map_or(f32::NAN, |d| (-d * 1000.0) as f32);
            Some(item)
        })
        .collect()
}

impl Layer for Quakes {
    fn period(&self) -> Duration {
        Duration::from_secs(300)
    }

    fn fetch(&mut self, net: &Net, _: &View) -> Result<(f64, Vec<Item>), String> {
        let url = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson";
        let v = json(&net.get(url, &[])?)?;
        if !v["features"].is_array() {
            return Err("unexpected payload".into());
        }
        self.held = (now(), parse(&v));
        Ok(self.held.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_fixture_and_bad_rows() {
        let v = serde_json::from_slice(include_bytes!("../../tests/fixtures/quakes.json")).unwrap();
        assert!(!parse(&v).is_empty());
        let bad = json!({"features": [null, {}, {"id": "a", "properties": {"mag": "big"}, "geometry": {"coordinates": [1, 2]}},
            {"id": 4, "properties": {"mag": 3}, "geometry": {"coordinates": [1, 2]}},
            {"id": "b", "properties": {"mag": 3, "place": 9}, "geometry": {"coordinates": [1, 2, null]}}]});
        let items = parse(&bad);
        assert_eq!(items.len(), 1);
        assert!(items[0].alt_m.is_nan());
    }
}
