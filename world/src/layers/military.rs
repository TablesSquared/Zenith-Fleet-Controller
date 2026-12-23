// [cheesecake] adsb.lol military-flagged aircraft, worldwide
use super::aircraft::parse;
use crate::layer::*;
use crate::net::Net;
use std::time::Duration;

pub struct Military;

impl Layer for Military {
    fn period(&self) -> Duration {
        Duration::from_secs(30)
    }

    fn fetch(&mut self, net: &Net, _: &View) -> Result<(f64, Vec<Item>), String> {
        Ok((now(), parse(&json(&net.get("https://api.adsb.lol/v2/mil", &[])?)?)))
    }
}
