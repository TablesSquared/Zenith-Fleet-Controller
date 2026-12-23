# World layers (optional extension)

Live public data on the globe: aircraft, satellites, traffic cameras, earthquakes, rain radar.
Inspired by, and in parts ported from, God's Eye View (https://github.com/bilawalsidhu/gods-eye-view, MIT,
(c) 2026 Bilawal Sidhu), reference commit 9f85849509ebd64accbe77fb7e646b91532d6265. Ported code keeps that
notice in `THIRD_PARTY_NOTICES.md`. The MIT licence covers code only; each feed keeps its own terms.
The upstream name is a trademark, so this extension is called "World layers".

## Rules

1. **Robots come first.** The feed service is its own process (`zfleet-world`, Rust) and its own key space `zw/`. It never opens `zf/`. If it crashes, is slow or is missing, robot control does not notice.
2. **Off means zero.** Off by default. Disabled: no process, no requests, no UI chunk loaded. Enable with `zfleet station --world` or the World button when the binary is present. Each layer has its own switch.
3. **Nothing runs unseen.** Layers draw only in the geographic view. In the metric map or while driving, the UI unsubscribes and the service stops fetching.
4. **Context only.** World data never reaches navigation, safety or any robot command.
5. **Honest data.** Every item shows source and age. Stale items fade and then disappear. Positions calculated between reports are marked estimated.
6. **Left out on purpose:** military aircraft and installation layers, classified satellites, licence-plate-reader locations, and tracking of people. Aircraft flagged military by the feed are dropped in the service.

## Layers, version 1

| Layer | Source (keyless, probed 2026-12-24) | Refresh | Terms shown in the UI |
|---|---|---|---|
| `aircraft` | api.adsb.lol `/v2/point/{lat}/{lng}/{nm}`, at most 250 nm around the view | 10 s | ODbL 1.0, adsb.lol contributors |
| `satellites` | celestrak.org GP JSON, groups `stations`, `visual`, `gps-ops`; SGP4 in the service | elements 6 h on disk, positions 1 s | CelesTrak |
| `cameras` | api.data.gov.sg traffic images (Singapore, LTA) | 60 s | Singapore Open Data Licence v1.0, with access date |
| `quakes` | earthquake.usgs.gov 2.5+ past day GeoJSON | 5 min | USGS |
| `radar` | api.rainviewer.com frame index; tiles go browser-direct | 10 min | RainViewer |

Vessels are later: the global feed needs a personal key.

## Wire

| Key | Payload |
|---|---|
| `zw/alive` | liveliness token |
| `zw/view` (UI puts) | `{"lat","lng","radius_nm","zoom"}`, sent at most once a second and only on change |
| `zw/status` | put + queryable: `{"<layer>":{"ok":bool,"age_s":int\|null,"count":int,"error":str\|null}}` |
| `zw/<layer>/pos` | put, drop: positions, binary below |
| `zw/<layer>/meta` | put on change + queryable: JSON `{"<id>":{...}}`, strings and links |
| `zw/cameras/image/<id>` | queryable: JPEG bytes of the newest frame, cached 60 s |

Positions, little-endian: header `u32 version=1, u32 count, f64 t`, then `count` records of 24 bytes:
`u32 id, f32 lat, f32 lng, f32 alt_m (NaN = unknown), f32 heading_deg (NaN = unknown), f32 speed_mps`.

A layer is fetched only while its `pos` key has a subscriber. One request at a time per source, 10 s timeout, body cap 8 MB, exponential backoff that respects `Retry-After`, and a generic User-Agent with no personal details.
Camera image hosts are allow-listed (`images.data.gov.sg`, https only, no redirects), so the queryable cannot be used to fetch other addresses.

## UI

`ui/src/world/`, loaded with a dynamic import, registered through the public panel and layer API plus a globe layer hook.
Markers are drawn on the GPU: positions go into typed arrays in a worker and into one instanced draw per layer, never one DOM element per item. Budget with everything on: 60 fps and under 4 ms of main-thread script per frame at 5000 items.
Click an item: teal ring, card with details, source and age, `Follow`, and for a camera its live picture. Search finds a callsign, satellite or camera and flies there. Robots always draw on top and always win the click.
