// [cheesecake] registry: one row per layer
use crate::layer::Layer;

pub mod aircraft;
pub mod alpr;
pub mod cameras;
pub mod fires;
pub mod launches;
pub mod military;
pub mod quakes;
pub mod radar;
pub mod satellites;
pub mod satellites_classified;
pub mod vessels;

type Make = fn() -> Box<dyn Layer>;

pub const REGISTRY: [(&str, Make); 12] = [
    ("aircraft", || Box::new(aircraft::Aircraft)),
    ("satellites", || Box::new(satellites::Satellites::new(&["stations", "visual", "gps-ops"]))),
    ("starlink", || Box::new(satellites::Satellites::new(&["starlink"]))),
    ("cameras", || Box::new(cameras::Cameras::default())),
    ("quakes", || Box::new(quakes::Quakes::default())),
    ("radar", || Box::new(radar::Radar)),
    ("military", || Box::new(military::Military)),
    ("satellites_classified", || Box::new(satellites_classified::Classified::default())),
    ("fires", || Box::new(fires::Fires::default())),
    ("launches", || Box::new(launches::Launches)),
    ("vessels", || Box::new(vessels::Vessels::default())),
    ("alpr", || Box::new(alpr::Alpr::default())),
];
