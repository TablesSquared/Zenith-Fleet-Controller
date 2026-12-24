// [cheesecake] a real zenoh-ts client: find an agent by liveliness and get one RPC reply
import { Config, Session } from '@eclipse-zenoh/zenoh-ts';

const [url, origin] = process.argv.slice(-2);
// [cheesecake] Node sends no Origin; send the one our page would
const Real = globalThis.WebSocket;
globalThis.WebSocket = class extends Real { constructor(u) { super(u, { headers: { origin } }); } };
const session = await Session.open(new Config(url));
let alive = null;
while (!alive) {
  for await (const reply of await session.liveliness().get('zf/*/alive')) alive = reply.result().keyexpr().toString();
  if (!alive) await new Promise((r) => setTimeout(r, 100));
}
let answer = null;
for await (const reply of await session.get(alive.replace('/alive', '/rpc/ping'), { payload: '{}' })) {
  answer = JSON.parse(reply.result().payload().toString());
}
console.log(JSON.stringify({ alive, answer }));
process.exit(0);
