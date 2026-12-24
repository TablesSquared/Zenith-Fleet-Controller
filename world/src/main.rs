// [cheesecake] zfleet-world: public world data over zw/**; never touches zf/
mod layer;
mod layers;
mod net;

use layer::*;
use net::Net;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::sleep;
use std::time::{Duration, Instant};
use zenoh::bytes::Encoding;
use zenoh::qos::CongestionControl;
use zenoh::Wait;

const USAGE: &str = "zfleet-world --connect tcp/127.0.0.1:7447 [--layers a,b] [--cache-dir PATH] [--once LAYER [--view lat,lng,nm]]";

type Jpegs = HashMap<u32, (Instant, Vec<u8>)>;

#[derive(Default)]
struct State {
    ok: bool,
    t: Option<f64>,
    count: usize,
    error: Option<String>,
}

#[derive(Default)]
struct Shared {
    view: Mutex<View>,
    status: Mutex<BTreeMap<&'static str, State>>,
    images: Mutex<HashMap<u32, String>>,
    stop: AtomicBool,
}

impl Shared {
    fn status_json(&self) -> Vec<u8> {
        let map: Map<String, Value> = self.status.lock().unwrap().iter()
            .map(|(name, s)| {
                let age = s.t.map(|t| (now() - t).max(0.0) as i64);
                (name.to_string(), json!({"ok": s.ok, "age_s": age, "count": s.count, "error": s.error}))
            })
            .collect();
        serde_json::to_vec(&map).unwrap_or_default()
    }
}

// [cheesecake] one thread per layer; fetches only while pos has a subscriber
fn run(session: zenoh::Session, name: &'static str, mut layer: Box<dyn Layer>, net: Arc<Net>, shared: Arc<Shared>) -> zenoh::Result<()> {
    let publisher = session
        .declare_publisher(format!("zw/{name}/pos"))
        .congestion_control(CongestionControl::Drop)
        .wait()?;
    let meta_key = format!("zw/{name}/meta");
    let meta = Arc::new(Mutex::new(b"{}".to_vec()));
    let held = meta.clone();
    let reply_key = meta_key.clone();
    let _queryable = session
        .declare_queryable(meta_key.clone())
        .callback(move |q| {
            let body = held.lock().unwrap().clone();
            let _ = q.reply(reply_key.clone(), body).encoding(Encoding::APPLICATION_JSON).wait();
        })
        .wait()?;

    let mut last: Vec<u8> = Vec::new(); // [cheesecake] latest positions, resent for late joiners
    let mut next_fetch = Instant::now();
    let mut next_send = Instant::now();
    let mut watched = false;
    while !shared.stop.load(Ordering::Relaxed) {
        sleep(Duration::from_millis(100));
        let matching = publisher.matching_status().wait()?.matching();
        if matching && !watched {
            next_send = Instant::now();
        }
        watched = matching;
        if !matching {
            continue;
        }
        if layer.needs_key() {
            let state = State { error: Some("needs key".into()), ..State::default() };
            shared.status.lock().unwrap().insert(name, state);
            continue;
        }
        let mut fresh = None;
        if Instant::now() >= next_fetch {
            let view = *shared.view.lock().unwrap();
            let result = layer.fetch(&net, &view);
            next_fetch = Instant::now() + layer.period();
            match result {
                Ok((t, items)) => {
                    let state = State { ok: true, t: Some(t), count: items.len(), error: None };
                    shared.status.lock().unwrap().insert(name, state);
                    if let Some(images) = layer.images() {
                        *shared.images.lock().unwrap() = images.into_iter().collect();
                    }
                    let body = meta_json(&items);
                    let changed = {
                        let mut m = meta.lock().unwrap();
                        let changed = *m != body;
                        if changed {
                            m.clone_from(&body);
                        }
                        changed
                    };
                    if changed {
                        session.put(&meta_key, body).encoding(Encoding::APPLICATION_JSON).wait()?;
                    }
                    fresh = Some(encode(t, &items));
                }
                Err(error) => {
                    let mut status = shared.status.lock().unwrap();
                    let state = status.entry(name).or_default();
                    // [cheesecake] "zoom in" means the old city must go
                    if error == "zoom in" {
                        *state = State::default();
                        fresh = Some(encode(now(), &[]));
                    } else if state.error.as_ref() != Some(&error) {
                        eprintln!("{name}: {error}");
                    }
                    state.ok = false;
                    state.error = Some(error);
                }
            }
        } else if Instant::now() >= next_send {
            fresh = layer.propagate().map(|(t, items)| {
                if let Some(s) = shared.status.lock().unwrap().get_mut(name) {
                    s.t = Some(t);
                }
                encode(t, &items)
            });
        }
        let due = Instant::now() >= next_send;
        let is_new = fresh.is_some();
        if let Some(bytes) = fresh {
            last = bytes;
        }
        if (is_new || due) && !last.is_empty() {
            publisher.put(last.clone()).wait()?;
            // [cheesecake] satellites every second, 5 s resend for the rest
            let every = layer.resend_s();
            next_send = Instant::now() + Duration::from_secs(every);
        }
    }
    Ok(())
}

// [cheesecake] JPEG of one camera, cached 60 s; only URLs a parser accepted are reachable
fn serve_images(session: &zenoh::Session, net: Arc<Net>, shared: Arc<Shared>) -> zenoh::Result<()> {
    let queries = session.declare_queryable("zw/cameras/image/*").wait()?;
    let cache: Arc<Mutex<Jpegs>> = Arc::default();
    for _ in 0..3 {
        let (queries, net, shared, cache) = (queries.handler().clone(), net.clone(), shared.clone(), cache.clone());
        std::thread::spawn(move || {
            while let Ok(query) = queries.recv() {
                let key = query.key_expr().as_str().to_string();
                let Some(id) = key.rsplit('/').next().and_then(|s| s.parse::<u32>().ok()) else {
                    let _ = query.reply_err("bad camera id").wait();
                    continue;
                };
                let held = cache.lock().unwrap().get(&id).filter(|(at, _)| at.elapsed().as_secs() < 60).map(|(_, b)| b.clone());
                let image = held.map_or_else(
                    || {
                        let url = shared.images.lock().unwrap().get(&id).cloned().ok_or("unknown camera")?;
                        let body = net.get(&url, &[("Digitraffic-User", "zfleet-world")])?;
                        if !body.starts_with(&[0xff, 0xd8]) {
                            return Err("not a JPEG".to_string());
                        }
                        let mut cache = cache.lock().unwrap();
                        cache.retain(|_, (at, _)| at.elapsed().as_secs() < 60);
                        if cache.len() < 64 {
                            cache.insert(id, (Instant::now(), body.clone()));
                        }
                        Ok(body)
                    },
                    Ok,
                );
                let _ = match image {
                    Ok(body) => query.reply(key, body).encoding(Encoding::IMAGE_JPEG).wait(),
                    Err(e) => query.reply_err(e).wait(),
                };
            }
        });
    }
    // [cheesecake] keep the queryable declared for the life of the process
    std::mem::forget(queries);
    Ok(())
}

fn once(name: &str, net: &Net, view: View) -> Result<(), String> {
    let (_, make) = layers::REGISTRY.iter().find(|(n, _)| *n == name).ok_or("unknown layer")?;
    let mut layer = make();
    if layer.needs_key() {
        println!("{name}: needs key");
        return Ok(());
    }
    let (t, items) = layer.fetch(net, &view)?;
    println!("{name}: {} items, age {:.0} s, pos {} B, meta {} B", items.len(), now() - t, encode(t, &items).len(), meta_json(&items).len());
    let mut groups: BTreeMap<String, usize> = BTreeMap::new();
    for i in &items {
        if let Some(g) = i.meta["pack"].as_str().or(i.meta["group"].as_str()) {
            *groups.entry(g.to_string()).or_default() += 1;
        }
    }
    if !groups.is_empty() {
        println!("  {groups:?}");
    }
    for i in items.iter().take(2) {
        println!("  id {} lat {:.4} lng {:.4} alt {:.0} m hdg {:.0} spd {:.0} {}", i.id, i.lat, i.lng, i.alt_m, i.heading, i.speed, i.meta);
    }
    Ok(())
}

fn main() {
    if let Err(e) = start() {
        eprintln!("zfleet-world: {e}");
        std::process::exit(1);
    }
}

fn start() -> Result<(), String> {
    let (mut connect, mut wanted, mut one) = (None, None, None);
    let mut cache = std::env::temp_dir().join("zfleet-world");
    let mut view = View::default();
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        if flag == "--help" || flag == "-h" {
            println!("{USAGE}");
            return Ok(());
        }
        let value = args.next().ok_or_else(|| format!("{flag} needs a value\n{USAGE}"))?;
        match flag.as_str() {
            "--connect" => connect = Some(value),
            "--layers" => wanted = Some(value),
            "--cache-dir" => cache = value.into(),
            "--once" => one = Some(value),
            "--view" => {
                let n: Vec<f64> = value.split(',').filter_map(|s| s.trim().parse().ok()).collect();
                let [lat, lng, nm] = n[..] else { return Err("--view lat,lng,nm".into()) };
                let body = json!({"lat": lat, "lng": lng, "radius_nm": nm}).to_string();
                view = View::parse(body.as_bytes()).ok_or("--view out of range")?;
            }
            _ => return Err(format!("unknown option {flag}\n{USAGE}")),
        }
    }
    let net = Arc::new(Net::new(cache));
    if let Some(name) = one {
        return once(&name, &net, view);
    }
    let connect = connect.ok_or(USAGE)?;
    let names: Vec<&str> = wanted.as_deref().map(|w| w.split(',').map(str::trim).collect()).unwrap_or_default();
    if let Some(bad) = names.iter().find(|n| !layers::REGISTRY.iter().any(|(r, _)| r == *n)) {
        return Err(format!("unknown layer {bad}"));
    }
    serve(&connect, &names, view, net).map_err(|e| e.to_string())
}

fn serve(connect: &str, names: &[&str], view: View, net: Arc<Net>) -> zenoh::Result<()> {
    let mut config = zenoh::Config::default();
    config.insert_json5("mode", "\"client\"")?;
    config.insert_json5("connect/endpoints", &json!([connect]).to_string())?;
    config.insert_json5("scouting/multicast/enabled", "false")?;
    // [cheesecake] zfleet station --secure passes these
    for (key, var) in [("user", "ZFLEET_USER"), ("password", "ZFLEET_PASSWORD")] {
        if let Ok(value) = std::env::var(var) {
            config.insert_json5(&format!("transport/auth/usrpwd/{key}"), &json!(value).to_string())?;
        }
    }
    let session = zenoh::open(config).wait()?;
    let shared = Arc::new(Shared { view: Mutex::new(view), ..Shared::default() });
    let flag = shared.clone();
    ctrlc::set_handler(move || flag.stop.store(true, Ordering::Relaxed))?;

    let views = shared.clone();
    let _view = session
        .declare_subscriber("zw/view")
        .callback(move |sample| {
            if let Some(v) = View::parse(&sample.payload().to_bytes()) {
                *views.view.lock().unwrap() = v;
            }
        })
        .wait()?;
    let statuses = shared.clone();
    let _status = session
        .declare_queryable("zw/status")
        .callback(move |q| {
            let _ = q.reply("zw/status", statuses.status_json()).encoding(Encoding::APPLICATION_JSON).wait();
        })
        .wait()?;

    let mut threads = Vec::new();
    for (name, make) in layers::REGISTRY {
        if !names.is_empty() && !names.contains(&name) {
            continue;
        }
        let layer = make();
        let error = layer.needs_key().then(|| "needs key".to_string());
        shared.status.lock().unwrap().insert(name, State { error, ..State::default() });
        if name == "cameras" {
            serve_images(&session, net.clone(), shared.clone())?;
        }
        let (s, n, sh) = (session.clone(), net.clone(), shared.clone());
        threads.push(std::thread::spawn(move || {
            if let Err(e) = run(s, name, layer, n, sh) {
                eprintln!("{name}: {e}");
            }
        }));
    }
    let _alive = session.liveliness().declare_token("zw/alive").wait()?;
    eprintln!("zfleet-world: {} layers on {connect}", threads.len());

    let mut sent = Vec::new();
    while !shared.stop.load(Ordering::Relaxed) {
        let status = shared.status_json();
        if status != sent {
            session.put("zw/status", status.clone()).encoding(Encoding::APPLICATION_JSON).wait()?;
            sent = status;
        }
        for _ in 0..20 {
            if !shared.stop.load(Ordering::Relaxed) {
                sleep(Duration::from_millis(100));
            }
        }
    }
    // [cheesecake] a fetch in flight may take 10 s; closing the session does not wait for it
    session.close().wait()?;
    eprintln!("zfleet-world: stopped");
    Ok(())
}
