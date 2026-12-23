// [cheesecake] adsb.lol point query (readsb field format)
use crate::layer::*;
use crate::net::Net;
use serde_json::{json, Value};
use std::time::Duration;

pub struct Aircraft;

pub fn parse(v: &Value) -> Vec<Item> {
    list(&v["ac"]).iter().filter_map(row).collect()
}

fn row(a: &Value) -> Option<Item> {
    let hex = text(&a["hex"])?;
    // [cheesecake] "~" marks a non-ICAO address; bit 24 keeps it apart from real ones
    let id = match hex.strip_prefix('~') {
        Some(h) => u32::from_str_radix(h, 16).ok()? | 1 << 24,
        None => u32::from_str_radix(hex, 16).ok()?,
    };
    // [cheesecake] fixed ground transmitters are not aircraft
    let ground = a["alt_baro"] == "ground";
    if ground && a["type"] == "adsb_icao_nt" && a["category"] == "C0" && num(&a["gs"]).is_none_or(|g| g <= 2.0) {
        return None;
    }
    let (lat, lng) = coords(&a["lat"], &a["lon"])?;
    let callsign = text(&a["flight"]);
    let mut item = Item::at(
        id,
        lat,
        lng,
        json!({
            "name": callsign.or(text(&a["r"])).unwrap_or(hex), "hex": hex, "callsign": callsign,
            "registration": text(&a["r"]), "type": text(&a["t"]), "squawk": text(&a["squawk"]),
            "source": "adsb.lol contributors (ODbL 1.0)",
        }),
    );
    let feet = if ground { Some(0.0) } else { num(&a["alt_geom"]).or(num(&a["alt_baro"])) };
    item.alt_m = feet.map_or(f32::NAN, |f| (f * 0.3048) as f32);
    item.heading = num(&a["track"]).or(num(&a["true_heading"])).map_or(f32::NAN, |h| h as f32);
    item.speed = num(&a["gs"]).map_or(0.0, |k| (k * 0.514444) as f32);
    Some(item)
}

impl Layer for Aircraft {
    fn period(&self) -> Duration {
        Duration::from_secs(10)
    }

    fn fetch(&mut self, net: &Net, view: &View) -> Result<(f64, Vec<Item>), String> {
        let url = format!(
            "https://api.adsb.lol/v2/point/{:.3}/{:.3}/{:.0}",
            view.lat,
            view.lng,
            view.radius_nm.min(250.0)
        );
        Ok((now(), parse(&json(&net.get(&url, &[])?)?)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_fixture_and_bad_rows() {
        let v = serde_json::from_slice(include_bytes!("../../tests/fixtures/aircraft.json")).unwrap();
        assert!(!parse(&v).is_empty());
        let bad = json!({"ac": [null, 5, {"hex": 7}, {"hex": "abc"}, {"hex": "abc", "lat": "x", "lon": 1},
            {"hex": "~a1", "lat": 1, "lon": 2, "alt_baro": [], "gs": "fast", "flight": 3}]});
        let items = parse(&bad);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, 0xa1 | 1 << 24);
        assert!(items[0].alt_m.is_nan());
        assert!(parse(&json!({"ac": "no"})).is_empty());
    }
}
