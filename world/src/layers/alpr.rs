// [cheesecake] OpenStreetMap surveillance:type=ALPR nodes via Overpass: locations and tags only
use crate::layer::*;
use crate::net::Net;
use serde_json::{json, Value};
use std::time::Duration;

pub const MAX_RADIUS_NM: f64 = 15.0;

#[derive(Default)]
pub struct Alpr {
    held: Option<(String, f64, Vec<Item>)>,
}

pub fn parse(v: &Value) -> Vec<Item> {
    list(&v["elements"])
        .iter()
        .filter_map(|e| {
            let t = &e["tags"];
            let alpr = text(&t["surveillance:type"])?.split(';').any(|p| p.trim().eq_ignore_ascii_case("alpr"));
            if e["type"] != "node" || !alpr {
                return None;
            }
            let id = e["id"].as_u64()?;
            let (lat, lng) = coords(&e["lat"], &e["lon"])?;
            let meta = json!({"name": text(&t["manufacturer"]).or(text(&t["brand"])).unwrap_or("Plate reader"),
                "operator": text(&t["operator"]), "model": text(&t["model"]), "zone": text(&t["surveillance:zone"]),
                "url": format!("https://www.openstreetmap.org/node/{id}"),
                "source": "© OpenStreetMap contributors (ODbL 1.0)"});
            let mut item = Item::at(hash(&format!("osm{id}")), lat, lng, meta);
            let direction = num(&t["camera:direction"]).or(num(&t["direction"]));
            item.heading = direction.filter(|d| (0.0..=360.0).contains(d)).map_or(f32::NAN, |d| (d % 360.0) as f32);
            Some(item)
        })
        .take(1500)
        .collect()
}

// [cheesecake] south,west,north,east snapped outward to 0.1 deg so small pans reuse the cache
pub fn bbox(view: &View) -> Result<[f64; 4], String> {
    if view.radius_nm > MAX_RADIUS_NM {
        return Err("zoom in".into());
    }
    let dlat = view.radius_nm / 60.0;
    let dlng = (dlat / view.lat.to_radians().cos().max(0.2)).min(0.5);
    let down = |v: f64| (v * 10.0).floor() / 10.0;
    let up = |v: f64| (v * 10.0).ceil() / 10.0;
    Ok([down(view.lat - dlat).max(-90.0), down(view.lng - dlng).max(-180.0), up(view.lat + dlat).min(90.0), up(view.lng + dlng).min(180.0)])
}

fn encode_query(q: &str) -> String {
    q.bytes()
        .map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

impl Layer for Alpr {
    fn period(&self) -> Duration {
        Duration::from_secs(5)
    }

    fn fetch(&mut self, net: &Net, view: &View) -> Result<(f64, Vec<Item>), String> {
        let [s, w, n, e] = bbox(view)?;
        let area = format!("{s:.1},{w:.1},{n:.1},{e:.1}");
        if let Some((a, t, items)) = &self.held {
            if *a == area && now() - t < 86400.0 {
                return Ok((*t, items.clone()));
            }
        }
        let query = format!(
            r#"[out:json][timeout:9];node["man_made"="surveillance"]["surveillance:type"~"(^|;) *ALPR *(;|$)",i]({area});out body 1500;"#
        );
        let url = format!("https://overpass-api.de/api/interpreter?data={}", encode_query(&query));
        // [cheesecake] a "remark" means the server gave up, not that the city is empty
        let good = |b: &[u8]| json(b).is_ok_and(|v| v["elements"].is_array() && v["remark"].is_null());
        let file = format!("alpr-{}.json", area.replace(',', "_"));
        let (t, body) = net.cached(&file, Duration::from_secs(86400), &url, &[], good)?;
        let items = parse(&json(&body)?);
        self.held = Some((area, t, items.clone()));
        Ok((t, items))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_fixture_bbox_and_bad_rows() {
        let v = serde_json::from_slice(include_bytes!("../../tests/fixtures/alpr.json")).unwrap();
        assert!(!parse(&v).is_empty());
        let tags = json!({"surveillance:type": "camera; ALPR", "direction": "NE"});
        let bad = json!({"elements": [null, {"type": "way"}, {"type": "node", "id": "x", "tags": tags},
            {"type": "node", "id": 13_000_000_000u64, "lat": 1, "lon": 2, "tags": tags}]});
        let items = parse(&bad);
        assert_eq!(items.len(), 1);
        assert!(items[0].heading.is_nan());
        let view = |radius_nm| View { lat: 33.75, lng: -84.39, radius_nm };
        assert_eq!(bbox(&view(16.0)), Err("zoom in".to_string()));
        let [s, w, n, e] = bbox(&view(15.0)).unwrap();
        assert!(s <= 33.5 && n >= 34.0 && n - s < 0.7 && e - w < 1.2);
    }
}
