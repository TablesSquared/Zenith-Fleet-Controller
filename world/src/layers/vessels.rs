// [cheesecake] Fintraffic digitraffic AIS (Baltic). AISStream is not ported, see THIRD_PARTY_NOTICES.md
use crate::layer::*;
use crate::net::Net;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;

const HEADERS: [(&str, &str); 2] = [("Digitraffic-User", "zfleet-world"), ("Accept-Encoding", "gzip")];

#[derive(Default)]
pub struct Vessels {
    names: (f64, HashMap<u32, Value>),
}

pub fn parse_names(v: &Value) -> HashMap<u32, Value> {
    list(v)
        .iter()
        .filter_map(|r| Some((u32::try_from(r["mmsi"].as_u64()?).ok()?, json!([text(&r["name"]), text(&r["destination"])]))))
        .collect()
}

pub fn parse(v: &Value, names: &HashMap<u32, Value>) -> Vec<Item> {
    list(&v["features"])
        .iter()
        .filter_map(|f| {
            let p = &f["properties"];
            let id = u32::try_from(f["mmsi"].as_u64()?).ok()?;
            let c = &f["geometry"]["coordinates"];
            let (lat, lng) = coords(&c[1], &c[0])?;
            let extra = names.get(&id).unwrap_or(&Value::Null);
            let name = extra[0].as_str().map_or_else(|| format!("MMSI {id}"), str::to_string);
            let meta = json!({"name": name, "mmsi": id, "destination": extra[1],
                "source": "Fintraffic / digitraffic.fi (CC BY 4.0)"});
            let mut item = Item::at(id, lat, lng, meta);
            // [cheesecake] AIS sentinels: heading 511, cog 360, sog 102.3 mean unknown
            let angle = |v: &Value| num(v).filter(|a| (0.0..360.0).contains(a));
            item.heading = angle(&p["heading"]).or(angle(&p["cog"])).map_or(f32::NAN, |a| a as f32);
            item.speed = num(&p["sog"]).filter(|s| *s < 102.0).map_or(0.0, |k| (k * 0.514444) as f32);
            item.alt_m = 0.0;
            Some(item)
        })
        .take(5000)
        .collect()
}

impl Layer for Vessels {
    fn period(&self) -> Duration {
        Duration::from_secs(30)
    }

    fn fetch(&mut self, net: &Net, view: &View) -> Result<(f64, Vec<Item>), String> {
        // [cheesecake] coverage is the Baltic; nothing to ask for elsewhere
        let reach_km = view.radius_nm * 1.852;
        if view.dist_km(60.0, 21.0) > reach_km + 1000.0 {
            return Ok((now(), Vec::new()));
        }
        if now() - self.names.0 > 3600.0 {
            let v = json(&net.get("https://meri.digitraffic.fi/api/ais/v1/vessels", &HEADERS)?)?;
            self.names = (now(), parse_names(&v));
        }
        let url = format!(
            "https://meri.digitraffic.fi/api/ais/v1/locations?latitude={:.3}&longitude={:.3}&radius={:.0}&from={:.0}",
            view.lat,
            view.lng,
            reach_km,
            (now() - 600.0) * 1000.0
        );
        let v = json(&net.get(&url, &HEADERS)?)?;
        Ok((now(), parse(&v, &self.names.1)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_fixture_and_bad_rows() {
        let v = serde_json::from_slice(include_bytes!("../../tests/fixtures/vessels.json")).unwrap();
        assert!(!parse(&v, &HashMap::new()).is_empty());
        let bad = json!({"features": [null, {"mmsi": "x"}, {"mmsi": 99999999999u64, "geometry": {"coordinates": [1, 2]}},
            {"mmsi": 1, "geometry": {"coordinates": [1, 2]}, "properties": {"heading": 511, "cog": 360, "sog": 102.3}}]});
        let items = parse(&bad, &parse_names(&json!([null, {"mmsi": 1, "name": 4}])));
        assert_eq!(items.len(), 1);
        assert!(items[0].heading.is_nan() && items[0].speed == 0.0);
    }
}
