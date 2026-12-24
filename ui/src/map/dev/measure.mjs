// [cheesecake] run from ui/: node src/map/dev/measure.mjs [screenshot.png]
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const browser = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(existsSync);
const server = await createServer({ server: { port: 5199 }, optimizeDeps: { noDiscovery: true, include: [] }, logLevel: 'error' });
await server.listen();
const profile = join(tmpdir(), 'zmap-dev-profile'); // [cheesecake] reused between runs
const chrome = spawn(browser, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1400,1200', 'about:blank']);
const port = await new Promise((done) => chrome.stderr.on('data', (d) => { const m = /127\.0\.0\.1:(\d+)/.exec(d); if (m) done(m[1]); }));
const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const waiting = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) waiting.get(m.id)?.(m.result);
  else if (m.method === 'Runtime.consoleAPICalled') console.log('console:', ...m.params.args.map((a) => a.value ?? a.description));
  else if (m.method === 'Runtime.exceptionThrown') console.log('exception:', m.params.exceptionDetails.exception?.description);
};
const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const value = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
await send('Runtime.enable');
await send('Page.navigate', { url: `http://127.0.0.1:${server.config.server.port}/src/map/dev/index.html` });
let result;
const png = async (path) => writeFileSync(path, Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
let shot = false;
for (let i = 0; i < 600 && !result; i++) {
  await new Promise((r) => setTimeout(r, 200));
  if (!shot && process.argv[2] && await value('window.__shot')) { shot = true; await png(process.argv[2].replace('.png', '-route.png')); }
  result = await value('window.__result');
}
console.log(await value("(()=>{const g=document.createElement('canvas').getContext('webgl');const e=g&&g.getExtension('WEBGL_debug_renderer_info');return 'gpu: '+(e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):'none')})()"));
for (const [k, v] of Object.entries(result ?? { error: 'no result' })) console.log(k, JSON.stringify(v));
if (process.argv[2]) await png(process.argv[2]);
ws.close();
chrome.kill();
await server.close();
process.exit();
