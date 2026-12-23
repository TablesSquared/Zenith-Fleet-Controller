// [cheesecake] one fetch path: timeout, body cap, no redirects, one in flight per host, backoff
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CAP: u64 = 8 * 1024 * 1024;
const AGENT: &str = "zfleet-world/0.1";
const KEY_VARS: [&str; 2] = ["FIRMS_MAP_KEY", "LL2_API_TOKEN"];

#[derive(Default)]
struct Host {
    until: Option<Instant>,
    fails: u32,
}

pub struct Net {
    agent: ureq::Agent,
    cache: PathBuf,
    hosts: Mutex<HashMap<String, Arc<Mutex<Host>>>>,
}

// [cheesecake] Retry-After wins, else 30 s doubling to 1 h
fn backoff(fails: u32, retry_after: Option<&str>) -> Duration {
    let asked = retry_after.and_then(|v| {
        let v = v.trim();
        v.parse::<u64>().ok().map(Duration::from_secs).or_else(|| {
            httpdate::parse_http_date(v).ok()?.duration_since(SystemTime::now()).ok()
        })
    });
    let own = Duration::from_secs((30u64 << fails.min(7)).min(3600));
    asked.map_or(own, |a| a.min(Duration::from_secs(86400)).max(Duration::from_secs(5)))
}

fn redact(mut s: String) -> String {
    for var in KEY_VARS {
        if let Ok(k) = std::env::var(var) {
            if !k.is_empty() {
                s = s.replace(&k, "***");
            }
        }
    }
    s
}

impl Net {
    pub fn new(cache: PathBuf) -> Self {
        let config = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(10)))
            .max_redirects(0)
            .http_status_as_error(false)
            .https_only(true)
            .user_agent(AGENT)
            .build();
        Net { agent: config.into(), cache, hosts: Mutex::default() }
    }

    pub fn get(&self, url: &str, headers: &[(&str, &str)]) -> Result<Vec<u8>, String> {
        let name = url.split('/').nth(2).unwrap_or("").to_string();
        let slot = self.hosts.lock().unwrap().entry(name.clone()).or_default().clone();
        let mut host = slot.lock().unwrap(); // [cheesecake] held for the whole request
        if let Some(until) = host.until {
            let left = until.saturating_duration_since(Instant::now()).as_secs();
            if left > 0 {
                return Err(format!("{name}: backing off {left} s"));
            }
        }
        // [cheesecake] CelesTrak was measured at 21 s for 7 kB, past the 10 s default
        let timeout = Duration::from_secs(if name == "celestrak.org" { 60 } else { 10 });
        let mut req = self.agent.get(url).config().timeout_global(Some(timeout)).build();
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        let failed = |host: &mut Host, retry: Option<&str>| {
            host.until = Some(Instant::now() + backoff(host.fails, retry));
            host.fails += 1;
        };
        let mut res = match req.call() {
            Ok(r) => r,
            Err(e) => {
                failed(&mut host, None);
                return Err(redact(format!("{name}: {e}")));
            }
        };
        let status = res.status().as_u16();
        if status != 200 {
            let retry = res.headers().get("retry-after").and_then(|v| v.to_str().ok()).map(str::to_string);
            // [cheesecake] a single missing item must not stall the whole host
            if status == 403 || status == 429 || status >= 500 {
                failed(&mut host, retry.as_deref());
            }
            return Err(format!("{name}: HTTP {status}"));
        }
        match res.body_mut().with_config().limit(CAP).read_to_vec() {
            Ok(body) => {
                *host = Host::default();
                Ok(body)
            }
            Err(e) => {
                failed(&mut host, None);
                Err(redact(format!("{name}: {e}")))
            }
        }
    }

    // [cheesecake] disk cache; `good` stops an error page from replacing the last good copy
    pub fn cached(
        &self,
        file: &str,
        ttl: Duration,
        url: &str,
        headers: &[(&str, &str)],
        good: impl Fn(&[u8]) -> bool,
    ) -> Result<(f64, Vec<u8>), String> {
        let path = self.cache.join(file);
        let held = std::fs::metadata(&path).and_then(|m| m.modified()).ok().and_then(|at| {
            let body = std::fs::read(&path).ok()?;
            Some((at, body))
        });
        let unix = |at: SystemTime| at.duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64());
        if let Some((at, body)) = &held {
            if at.elapsed().is_ok_and(|age| age < ttl) {
                return Ok((unix(*at), body.clone()));
            }
        }
        let fresh = self.get(url, headers).and_then(|b| {
            if good(&b) {
                Ok(b)
            } else {
                Err("unexpected payload".to_string())
            }
        });
        match (fresh, held) {
            (Ok(body), _) => {
                let tmp = path.with_extension("tmp");
                let saved = std::fs::create_dir_all(&self.cache)
                    .and_then(|_| std::fs::write(&tmp, &body))
                    .and_then(|_| std::fs::rename(&tmp, &path));
                if let Err(e) = saved {
                    eprintln!("cache write failed: {e}");
                }
                Ok((unix(SystemTime::now()), body))
            }
            (Err(_), Some((at, body))) => Ok((unix(at), body)), // [cheesecake] stale beats nothing; age shows it
            (Err(e), None) => Err(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_respects_retry_after_and_grows() {
        assert_eq!(backoff(0, None).as_secs(), 30);
        assert_eq!(backoff(2, None).as_secs(), 120);
        assert_eq!(backoff(40, None).as_secs(), 3600);
        assert_eq!(backoff(0, Some("90")).as_secs(), 90);
        assert_eq!(backoff(0, Some("garbage")).as_secs(), 30);
        let date = httpdate::fmt_http_date(SystemTime::now() + Duration::from_secs(300));
        assert!((295..=300).contains(&backoff(0, Some(&date)).as_secs()));
    }
}
