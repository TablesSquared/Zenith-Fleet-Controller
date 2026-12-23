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
6. **One layer, one file.** Each layer is one Rust source implementing the `Layer` trait plus one entry in the UI layer table, so adding a feed touches nothing else.
7. **Public data only.** Layers show what the public source publishes. Layers that need a key are listed as "needs key" and stay off until the key is in the environment. Keys never reach the browser or the logs.

## Two downloads

| Release | Contains |
|---|---|
| `zenith-core` | Robot control only. No `world/`, no `ui/src/world/`, no World button, no feed code |
| `zenith-full` | Core plus the World module, installed but off until enabled |

World is removable: deleting `world/` and `ui/src/world/` leaves a working core with no other edit. The shell finds the UI part with `import.meta.glob`, and the station looks for the `zfleet-world` binary, so core never imports either by name. Dropping the module into a core install adds it.
In the full version it can be disabled three ways: the World button, `zfleet station --no-world` (hides the button and refuses to start the service), or `world: false` in the station settings. The choice is remembered.
Check before every release: build, tests and demo pass with both folders deleted.

## Layers

The goal is the upstream feature set, delivered in waves. Exact endpoints, terms and quirks come from upstream `DATA_SOURCES.md` and the matching provider file.

**Wave 1** (first five probed 2026-12-24, keyless)

| Layer | Source | Refresh |
|---|---|---|
| `aircraft` | api.adsb.lol `/v2/point/{lat}/{lng}/{nm}`, at most 250 nm around the view | 10 s |
| `satellites` | celestrak.org GP JSON (`stations`, `visual`, `gps-ops`, `starlink` as a separate switch); SGP4 in the service | elements 6 h on disk, positions 1 s |
| `cameras` | public traffic and web cameras: Singapore LTA first, then the other keyless upstream packs | 60 s, or the source's own interval |
| `quakes` | earthquake.usgs.gov 2.5+ past day | 5 min |
| `radar` | api.rainviewer.com frame index; tiles go browser-direct | 10 min |
| `military` | adsb.lol military-flagged aircraft | 30 s |
| `satellites_classified` | amateur visual-observation element sets (mmccants.org) | 24 h |
| `alpr` | mapped licence-plate-reader camera locations from OpenStreetMap (ODbL), for the city in view. Locations and tags only, no plate data or images | 24 h on disk |
| `fires` | NASA FIRMS | 30 min |
| `launches` | upstream launch provider | 30 min |
| `vessels` | digitraffic AIS (Baltic, keyless); AISStream worldwide with `AISSTREAM_API_KEY` | live |

**Wave 2:** `transit` and `rail`, `bikeshare`, `wind`, `cyclones`, `lightning`, `air_quality`, `radio` (world radio stations), `installations`, `datacenters`, `dams`, `cables`, `gnss` integrity, road `traffic` (simulated, labelled so).

**Wave 3, viewing features:** follow with trail, chase and cockpit view, nearby search by radius, satellite pass times, share links, Sentinel-2 recent imagery, timeline replay, sensor looks (CRT, night vision, thermal, noir), detection boxes, HUD, scene director, voice, local SDR input, MCP access.

Datasets with NonCommercial or ShareAlike terms are fetched at run time and never committed to this repository. Each layer shows its attribution while it is on.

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
Camera image hosts are allow-listed per source (https only, no redirects), so the queryable cannot be used to fetch other addresses.

## UI

`ui/src/world/`, loaded with a dynamic import, registered through the public panel and layer API plus a globe layer hook.
Markers are drawn on the GPU: positions go into typed arrays in a worker and into one instanced draw per layer, never one DOM element per item. Budget with everything on: 60 fps and under 4 ms of main-thread script per frame at 5000 items.
Click an item: teal ring, card with details, source and age, `Follow`, and for a camera its live picture. Search finds a callsign, satellite or camera and flies there. Robots always draw on top and always win the click.
