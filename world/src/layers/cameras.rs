// [cheesecake] public traffic cameras: a table of keyless packs
use crate::layer::*;
use crate::net::Net;
use serde_json::{json, Value};
use std::time::Duration;

pub struct Cam {
    key: String,
    name: String,
    lat: f64,
    lng: f64,
    image: String,
}

pub struct Pack {
    pub name: &'static str,
    at: (f64, f64),
    reach_km: f64,
    ttl_s: f64,
    urls: fn() -> Vec<String>,
    origin: &'static str, // [cheesecake] image allow-list: https prefix ending in "/"
    attribution: &'static str,
    parse: fn(&Value) -> Vec<Cam>,
}

fn cam(key: String, name: Option<&str>, at: Option<(f64, f64)>, image: Option<String>) -> Option<Cam> {
    let (lat, lng) = at?;
    let name = name.map_or_else(|| key.clone(), str::to_string);
    Some(Cam { key, name, lat, lng, image: image? })
}

fn id_of(v: &Value) -> Option<String> {
    text(v).map(str::to_string).or_else(|| v.as_u64().map(|n| n.to_string()))
}

fn sg(v: &Value) -> Vec<Cam> {
    list(&v["items"])
        .iter()
        .flat_map(|i| list(&i["cameras"]))
        .filter_map(|c| {
            let id = id_of(&c["camera_id"])?;
            let at = coords(&c["location"]["latitude"], &c["location"]["longitude"]);
            cam(format!("sg-{id}"), Some(&format!("Singapore camera {id}")), at, text(&c["image"]).map(str::to_string))
        })
        .collect()
}

// [cheesecake] Socrata rows; the upstream rows.json view now answers 410
fn austin(v: &Value) -> Vec<Cam> {
    list(v)
        .iter()
        .filter_map(|r| {
            let id = id_of(&r["camera_id"]).filter(|i| i.bytes().all(|b| b.is_ascii_alphanumeric()))?;
            if r["camera_status"].as_str().is_some_and(|s| !s.eq_ignore_ascii_case("TURNED_ON")) {
                return None;
            }
            let c = &r["location"]["coordinates"];
            let image = format!("https://cctv.austinmobility.io/image/{id}.jpg");
            cam(format!("austin-{id}"), text(&r["location_name"]), coords(&c[1], &c[0]), Some(image))
        })
        .collect()
}

fn caltrans(v: &Value) -> Vec<Cam> {
    list(&v["data"])
        .iter()
        .filter_map(|row| {
            let c = &row["cctv"];
            if !text(&c["inService"])?.eq_ignore_ascii_case("true") {
                return None;
            }
            let image = text(&c["imageData"]["static"]["currentImageURL"])?.to_string();
            let loc = &c["location"];
            // [cheesecake] the image path is unique and stable
            cam(format!("ca-{image}"), text(&loc["locationName"]), coords(&loc["latitude"], &loc["longitude"]), Some(image))
        })
        .collect()
}

fn tfl(v: &Value) -> Vec<Cam> {
    list(v)
        .iter()
        .filter_map(|p| {
            let prop = |k: &str| list(&p["additionalProperties"]).iter().find(|a| a["key"] == k).and_then(|a| text(&a["value"]));
            if !prop("available")?.eq_ignore_ascii_case("true") {
                return None;
            }
            let id = text(&p["id"])?;
            cam(format!("tfl-{id}"), text(&p["commonName"]), coords(&p["lat"], &p["lon"]), prop("imageUrl").map(str::to_string))
        })
        .collect()
}

fn fintraffic(v: &Value) -> Vec<Cam> {
    let mut out = Vec::new();
    for f in list(&v["features"]) {
        let p = &f["properties"];
        let c = &f["geometry"]["coordinates"];
        if p["collectionStatus"] != "GATHERING" {
            continue;
        }
        for preset in list(&p["presets"]) {
            let id = text(&preset["id"]).filter(|i| i.bytes().all(|b| b.is_ascii_alphanumeric()));
            let Some(id) = id.filter(|_| preset["inCollection"] == true) else {
                continue;
            };
            let image = format!("https://weathercam.digitraffic.fi/{id}.jpg");
            out.extend(cam(format!("fi-{id}"), text(&p["name"]), coords(&c[1], &c[0]), Some(image)));
        }
    }
    out
}

fn drivebc(v: &Value) -> Vec<Cam> {
    list(v)
        .iter()
        .filter_map(|r| {
            let id = r["id"].as_u64().filter(|_| r["is_on"] == true && r["should_appear"] == true)?;
            let c = &r["location"]["coordinates"];
            let image = format!("https://www.drivebc.ca/images/{id}.jpg");
            cam(format!("bc-{id}"), text(&r["name"]), coords(&c[1], &c[0]), Some(image))
        })
        .collect()
}

fn calgary(v: &Value) -> Vec<Cam> {
    list(v)
        .iter()
        .filter_map(|r| {
            // [cheesecake] rows publish http links for an https host
            let image = text(&r["camera_url"]["url"])?.replacen("http://", "https://", 1);
            let c = &r["point"]["coordinates"];
            let name = text(&r["camera_url"]["description"]).or(text(&r["camera_location"]));
            cam(format!("yyc-{image}"), name, coords(&c[1], &c[0]), Some(image))
        })
        .collect()
}

fn iceland(v: &Value) -> Vec<Cam> {
    list(v)
        .iter()
        .filter_map(|r| {
            let image = text(&r["Slod"])?.to_string();
            let name = text(&r["Skyring"]).or(text(&r["Myndavel"]));
            cam(format!("is-{image}"), name, coords(&r["Breidd"], &r["Lengd"]), Some(image))
        })
        .collect()
}

fn nyc(v: &Value) -> Vec<Cam> {
    list(v)
        .iter()
        .filter_map(|r| {
            let online = r["isOnline"] == true || text(&r["isOnline"]).is_some_and(|s| s.eq_ignore_ascii_case("true"));
            let id = text(&r["id"]).filter(|i| online && i.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))?;
            let image = format!("https://webcams.nyctmc.org/api/cameras/{id}/image");
            cam(format!("nyc-{id}"), text(&r["name"]), coords(&r["latitude"], &r["longitude"]), Some(image))
        })
        .collect()
}

pub const PACKS: [Pack; 9] = [
    Pack {
        name: "singapore", at: (1.35, 103.82), reach_km: 40.0, ttl_s: 60.0,
        urls: || vec!["https://api.data.gov.sg/v1/transport/traffic-images".into()],
        origin: "https://images.data.gov.sg/api/traffic-images/",
        attribution: "Land Transport Authority via data.gov.sg, Singapore Open Data Licence 1.0 (https://data.gov.sg/open-data-licence)",
        parse: sg,
    },
    Pack {
        name: "austin", at: (30.27, -97.74), reach_km: 60.0, ttl_s: 21600.0,
        urls: || vec!["https://data.austintexas.gov/resource/b4k4-adkb.json?$limit=2000".into()],
        origin: "https://cctv.austinmobility.io/image/",
        attribution: "Austin Transportation & Public Works",
        parse: austin,
    },
    Pack {
        name: "caltrans", at: (37.0, -120.0), reach_km: 700.0, ttl_s: 21600.0,
        urls: || (1..=12).map(|d| format!("https://cwwp2.dot.ca.gov/data/d{d}/cctv/cctvStatusD{d:02}.json")).collect(),
        origin: "https://cwwp2.dot.ca.gov/",
        attribution: "Caltrans",
        parse: caltrans,
    },
    Pack {
        name: "tfl", at: (51.5, -0.12), reach_km: 60.0, ttl_s: 21600.0,
        urls: || vec!["https://api.tfl.gov.uk/Place/Type/JamCam".into()],
        origin: "https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/",
        attribution: "Powered by TfL Open Data",
        parse: tfl,
    },
    Pack {
        name: "fintraffic", at: (64.0, 26.0), reach_km: 700.0, ttl_s: 21600.0,
        urls: || vec!["https://tie.digitraffic.fi/api/weathercam/v1/stations".into()],
        origin: "https://weathercam.digitraffic.fi/",
        attribution: "Fintraffic / digitraffic.fi (CC BY 4.0)",
        parse: fintraffic,
    },
    Pack {
        name: "drivebc", at: (54.0, -125.0), reach_km: 900.0, ttl_s: 21600.0,
        urls: || vec!["https://www.drivebc.ca/api/webcams/".into()],
        origin: "https://www.drivebc.ca/images/",
        attribution: "DriveBC, Open Government Licence - British Columbia",
        parse: drivebc,
    },
    Pack {
        name: "calgary", at: (51.05, -114.07), reach_km: 60.0, ttl_s: 21600.0,
        urls: || vec!["https://data.calgary.ca/resource/k7p9-kppz.json?$limit=500".into()],
        origin: "https://trafficcam.calgary.ca/",
        attribution: "Contains information licensed under the Open Government Licence - City of Calgary",
        parse: calgary,
    },
    Pack {
        name: "iceland", at: (65.0, -19.0), reach_km: 350.0, ttl_s: 21600.0,
        urls: || vec!["https://gagnaveita.vegagerdin.is/api/vefmyndavelar2014_1".into()],
        origin: "https://www.vegagerdin.is/vgdata/vefmyndavelar/",
        attribution: "Icelandic Road and Coastal Administration (IRCA), CC BY 4.0",
        parse: iceland,
    },
    Pack {
        name: "nyc", at: (40.71, -74.0), reach_km: 50.0, ttl_s: 21600.0,
        urls: || vec!["https://webcams.nyctmc.org/api/cameras".into()],
        origin: "https://webcams.nyctmc.org/api/cameras/",
        attribution: "NYC DOT Traffic Management Center",
        parse: nyc,
    },
];

pub fn allowed(pack: &Pack, url: &str) -> bool {
    url.strip_prefix(pack.origin)
        .is_some_and(|rest| !rest.is_empty() && !rest.contains("..") && url.bytes().all(|b| b.is_ascii_graphic()))
}

pub fn items(pack: &Pack, v: &Value) -> Vec<(Item, String)> {
    (pack.parse)(v)
        .into_iter()
        .filter(|c| allowed(pack, &c.image))
        .map(|c| {
            let meta = json!({"name": c.name, "pack": pack.name, "source": pack.attribution});
            (Item::at(hash(&c.key), c.lat, c.lng, meta), c.image)
        })
        .collect()
}

// [cheesecake] one pack catalog: when it was read, (item, image url)
type Catalog = (f64, Vec<(Item, String)>);

#[derive(Default)]
pub struct Cameras {
    loaded: [Option<Catalog>; 9],
    shown: Vec<(u32, String)>,
}

impl Cameras {
    fn load(net: &Net, pack: &Pack) -> Result<Vec<(Item, String)>, String> {
        let mut out = Vec::new();
        let mut error = None;
        for url in (pack.urls)() {
            match net.get(&url, &[("Accept", "application/json"), ("Digitraffic-User", "zfleet-world")]).and_then(|b| json(&b)) {
                Ok(v) => out.extend(items(pack, &v)),
                Err(e) => error = Some(e),
            }
        }
        match error {
            Some(e) if out.is_empty() => Err(format!("{}: {e}", pack.name)),
            _ => Ok(out),
        }
    }
}

impl Layer for Cameras {
    fn period(&self) -> Duration {
        Duration::from_secs(10)
    }

    fn fetch(&mut self, net: &Net, view: &View) -> Result<(f64, Vec<Item>), String> {
        let reach = view.radius_nm * 1.852;
        let mut error = None;
        let mut oldest = now();
        let mut found: Vec<(f64, &(Item, String))> = Vec::new();
        for (pack, slot) in PACKS.iter().zip(&mut self.loaded) {
            if view.dist_km(pack.at.0, pack.at.1) > reach + pack.reach_km {
                continue;
            }
            if slot.as_ref().is_none_or(|(t, _)| now() - t >= pack.ttl_s) {
                match Self::load(net, pack) {
                    Ok(list) => {
                        eprintln!("cameras: {} {}", pack.name, list.len());
                        *slot = Some((now(), list));
                    }
                    Err(e) => {
                        if !e.contains("backing off") {
                            eprintln!("cameras: {e}");
                        }
                        error = Some(e);
                    }
                }
            }
            if let Some((t, list)) = slot {
                oldest = oldest.min(*t);
                found.extend(list.iter().map(|c| (view.dist_km(c.0.lat as f64, c.0.lng as f64), c)));
            }
        }
        if found.is_empty() {
            if let Some(e) = error {
                return Err(e);
            }
        }
        found.sort_by(|a, b| a.0.total_cmp(&b.0));
        found.truncate(5000);
        self.shown = found.iter().map(|(_, c)| (c.0.id, c.1.clone())).collect();
        Ok((oldest, found.into_iter().map(|(_, c)| c.0.clone()).collect()))
    }

    fn images(&self) -> Option<Vec<(u32, String)>> {
        Some(self.shown.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_fixture_allow_list_and_bad_rows() {
        let v: Value = serde_json::from_slice(include_bytes!("../../tests/fixtures/cameras_sg.json")).unwrap();
        assert!(!items(&PACKS[0], &v).is_empty());
        let p = &PACKS[0];
        assert!(allowed(p, "https://images.data.gov.sg/api/traffic-images/a.jpg"));
        for url in ["http://images.data.gov.sg/api/traffic-images/a.jpg", "https://images.data.gov.sg.evil.test/api/traffic-images/a.jpg",
            "https://images.data.gov.sg/api/traffic-images/../x", "https://169.254.169.254/", "https://images.data.gov.sg/api/traffic-images/"] {
            assert!(!allowed(p, url), "{url}");
        }
        // [cheesecake] every parser must shrug off junk
        let junk = json!({"items": [null, {"cameras": [null, {"camera_id": []}]}], "data": [null, 4, {"cctv": 2}],
            "features": [null, {"properties": {"presets": 3}}], "meta": 1});
        let rows = json!([null, 3, {"id": {}, "lat": "a", "additionalProperties": 7, "Slod": 1, "camera_url": []}]);
        for pack in &PACKS {
            assert!((pack.parse)(&junk).is_empty(), "{}", pack.name);
            assert!((pack.parse)(&rows).is_empty(), "{}", pack.name);
        }
    }
}
