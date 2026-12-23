// [cheesecake] Launch Library 2, rolling 30 days; 15 calls/hour without a token, so disk cached
use crate::layer::*;
use crate::net::Net;
use serde_json::{json, Value};
use std::time::{Duration, SystemTime};

pub struct Launches;

pub fn parse(v: &Value) -> Vec<Item> {
    list(&v["results"])
        .iter()
        .filter_map(|r| {
            let pad = &r["pad"];
            let (lat, lng) = coords(&pad["latitude"], &pad["longitude"])?;
            let id = text(&r["id"])?;
            let meta = json!({"name": text(&r["name"]), "net": text(&r["net"]), "status": text(&r["status"]["name"]),
                "provider": text(&r["launch_service_provider"]["name"]), "pad": text(&pad["name"]),
                "location": text(&pad["location"]["name"]), "source": "Launch Library 2, The Space Devs"});
            Some(Item::at(hash(id), lat, lng, meta))
        })
        .collect()
}

// [cheesecake] civil date from unix seconds (Howard Hinnant's algorithm)
fn iso_date(unix: u64) -> String {
    let z = (unix / 86400) as i64 + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    format!("{:04}-{m:02}-{d:02}", yoe + era * 400 + i64::from(m <= 2))
}

impl Layer for Launches {
    fn period(&self) -> Duration {
        Duration::from_secs(60)
    }

    fn fetch(&mut self, net: &Net, _: &View) -> Result<(f64, Vec<Item>), String> {
        let today = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_secs());
        let url = format!(
            "https://ll.thespacedevs.com/2.3.0/launches/?net__gte={}&net__lte={}&limit=100&mode=normal",
            iso_date(today - 30 * 86400),
            iso_date(today + 86400)
        );
        let auth = std::env::var("LL2_API_TOKEN").ok().map(|t| format!("Token {}", t.trim()));
        let headers: Vec<(&str, &str)> = auth.iter().map(|a| ("Authorization", a.as_str())).collect();
        let good = |b: &[u8]| json(b).is_ok_and(|v| v["results"].is_array());
        let (t, body) = net.cached("launches.json", Duration::from_secs(1800), &url, &headers, good)?;
        Ok((t, parse(&json(&body)?)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_fixture_dates_and_bad_rows() {
        assert_eq!(iso_date(0), "1970-01-01");
        assert_eq!(iso_date(1_798_070_400), "2026-12-24");
        assert_eq!(iso_date(1_709_164_800), "2024-02-29");
        let v = serde_json::from_slice(include_bytes!("../../tests/fixtures/launches.json")).unwrap();
        assert!(!parse(&v).is_empty());
        let bad = json!({"results": [null, {"id": "a", "pad": null}, {"pad": {"latitude": 1, "longitude": 2}}, {"id": "b", "pad": {"latitude": "1", "longitude": "2"}, "status": 5}]});
        assert_eq!(parse(&bad).len(), 1);
    }
}
