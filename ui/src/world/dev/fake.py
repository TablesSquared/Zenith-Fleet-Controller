# [cheesecake] load-test publisher: python fake.py [aircraft=5000] [satellites=11000]; do not run beside zfleet-world
import json, math, random, struct, sys, time
import zenoh

counts = {"aircraft": int(sys.argv[1]) if len(sys.argv) > 1 else 5000,
          "starlink": int(sys.argv[2]) if len(sys.argv) > 2 else 11000}
config = zenoh.Config()
config.insert_json5("mode", '"client"')
config.insert_json5("connect/endpoints", '["tcp/127.0.0.1:7447"]')
config.insert_json5("scouting/multicast/enabled", "false")
session = zenoh.open(config)
rnd = random.Random(1)
items = {name: [(i + 1, math.degrees(math.asin(rnd.uniform(-0.99, 0.99))), rnd.uniform(-180, 180),
                 10000.0 if name == "aircraft" else 550000.0, rnd.uniform(0, 360), 230.0 if name == "aircraft" else 7600.0)
                for i in range(n)] for name, n in counts.items()}
meta = {name: json.dumps({str(i[0]): {"name": f"{name[:3].upper()}{i[0]}", "source": "fake publisher"} for i in rows}).encode()
        for name, rows in items.items()}
keep = [session.declare_queryable(f"zw/{n}/meta", lambda q, n=n: q.reply(f"zw/{n}/meta", meta[n])) for n in items]
keep.append(session.liveliness().declare_token("zw/alive"))
pubs = {n: session.declare_publisher(f"zw/{n}/pos") for n in items}
tick = 0
while True:
    now = time.time()
    for name, rows in items.items():
        if name == "starlink" or tick % 10 == 0:
            body = b"".join(struct.pack("<Ifffff", *r) for r in rows)
            pubs[name].put(struct.pack("<IId", 1, len(rows), now) + body)
    session.put("zw/status", json.dumps({n: {"ok": True, "age_s": 0, "count": len(r), "error": None} for n, r in items.items()}))
    tick += 1
    time.sleep(1)
