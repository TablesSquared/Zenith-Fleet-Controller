// [cheesecake] NASA FIRMS area CSV around the view; needs FIRMS_MAP_KEY
use crate::layer::*;
use crate::net::Net;
use serde_json::json;
use std::time::Duration;

#[derive(Default)]
pub struct Fires {
    held: Option<(String, f64, Vec<Item>)>,
}

fn key() -> Option<String> {
    std::env::var("FIRMS_MAP_KEY").ok().map(|k| k.trim().to_string()).filter(|k| k.chars().all(|c| c.is_ascii_alphanumeric()) && !k.is_empty())
}

pub fn parse(csv: &str) -> Vec<Item> {
    let mut lines = csv.lines();
    let head: Vec<&str> = lines.next().unwrap_or("").split(',').collect();
    let col = |name: &str| head.iter().position(|h| *h == name);
    let (Some(la), Some(lo)) = (col("latitude"), col("longitude")) else {
        return Vec::new();
    };
    let (frp, date, time, conf, sat) = (col("frp"), col("acq_date"), col("acq_time"), col("confidence"), col("satellite"));
    lines
        .filter_map(|line| {
            let f: Vec<&str> = line.split(',').collect();
            let get = |i: Option<usize>| i.and_then(|i| f.get(i)).copied();
            let lat: f64 = get(Some(la))?.parse().ok().filter(|v: &f64| v.abs() <= 90.0)?;
            let lng: f64 = get(Some(lo))?.parse().ok().filter(|v: &f64| v.abs() <= 180.0)?;
            let when = format!("{} {}", get(date).unwrap_or(""), get(time).unwrap_or(""));
            let meta = json!({"name": "Fire detection", "frp_mw": get(frp).and_then(|v| v.parse::<f64>().ok()),
                "acquired_utc": when, "confidence": get(conf), "satellite": get(sat), "source": "NASA FIRMS"});
            Some(Item::at(hash(&format!("{lat},{lng},{when}")), lat, lng, meta))
        })
        .take(5000) // [cheesecake] UI budget
        .collect()
}

impl Layer for Fires {
    fn period(&self) -> Duration {
        Duration::from_secs(30)
    }

    fn needs_key(&self) -> bool {
        key().is_none()
    }

    fn fetch(&mut self, net: &Net, view: &View) -> Result<(f64, Vec<Item>), String> {
        let key = key().ok_or("needs key")?;
        let d = (view.radius_nm / 60.0).clamp(1.0, 20.0);
        let area = format!(
            "{:.0},{:.0},{:.0},{:.0}",
            (view.lng - d).max(-180.0),
            (view.lat - d).max(-90.0),
            (view.lng + d).min(180.0),
            (view.lat + d).min(90.0)
        );
        match &self.held {
            Some((a, t, items)) if *a == area && now() - t < 1800.0 => Ok((*t, items.clone())),
            _ => {
                let url = format!("https://firms.modaps.eosdis.nasa.gov/api/area/csv/{key}/VIIRS_NOAA20_NRT/{area}/1");
                let body = net.get(&url, &[])?;
                let csv = String::from_utf8_lossy(&body);
                if !csv.starts_with("latitude,") && !csv.starts_with("country_id,") {
                    return Err("FIRMS refused the request (check the key)".into());
                }
                let (t, items) = (now(), parse(&csv));
                self.held = Some((area, t, items.clone()));
                Ok((t, items))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // [cheesecake] synthetic: no key here; columns follow the FIRMS VIIRS CSV header
    #[test]
    fn csv_and_bad_rows() {
        let csv = "latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight\n\
            1.5,103.9,330,0.4,0.4,2026-12-24,0612,N20,VIIRS,n,2.0NRT,290,4.2,D\n\
            x,103.9\n99,1,1\n\n1.0";
        let items = parse(csv);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].meta["frp_mw"], 4.2);
        assert!(parse("Invalid MAP_KEY.").is_empty());
    }
}
