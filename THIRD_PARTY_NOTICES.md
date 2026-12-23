# Third-party notices

## God's Eye View

`world/` (crate `zfleet-world`) ports feed knowledge from
https://github.com/bilawalsidhu/gods-eye-view at commit `9f85849509ebd64accbe77fb7e646b91532d6265`.
Ported: endpoints, field meanings, record normalising and filtering, back-off handling for

- adsb.lol aircraft and military feeds, including the ground-transmitter filter
- CelesTrak and SeeSat-L (mmccants.org) element sets
- USGS earthquake snapshot rules
- camera packs: Singapore, Austin, Caltrans, TfL, Fintraffic, DriveBC, Calgary, Iceland, NYC, and image-host pinning
- Launch Library 2 query
- NASA FIRMS and Digitraffic AIS access
- ALPR node tags and query shape

Not ported: AISStream (upstream records it as closed to new keys and ending 31 December 2026), the other camera packs.

```
MIT License

Copyright (c) 2026 Bilawal Sidhu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Data

The MIT licence covers code only. Each feed keeps its own terms; the service sends each item's
attribution in its `source` meta field. `world/tests/fixtures/` holds a few records from real
responses, used only by the parser tests:

| Fixture | Source and terms |
|---|---|
| `aircraft.json` | adsb.lol contributors, ODbL 1.0 |
| `alpr.json` | © OpenStreetMap contributors, ODbL 1.0 |
| `cameras_sg.json` | Contains information from Traffic Images accessed on 2026-12-24 from data.gov.sg, made available under the Singapore Open Data Licence 1.0 (https://data.gov.sg/open-data-licence) |
| `celestrak.json` | CelesTrak (celestrak.org), Dr. T.S. Kelso |
| `classfd.zip` | Mike McCants' SeeSat-L element sets (mmccants.org), no published licence |
| `launches.json` | Launch Library 2, The Space Devs |
| `quakes.json` | U.S. Geological Survey, public domain |
| `radar.json` | RainViewer |
| `vessels.json` | Fintraffic / digitraffic.fi, CC BY 4.0 |
