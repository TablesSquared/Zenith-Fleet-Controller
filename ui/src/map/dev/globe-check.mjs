// [cheesecake] run from ui/: node src/map/dev/globe-check.mjs <screenshot dir>   (switches streets on: real tile requests)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const shots = process.argv[2] ?? join(tmpdir(), 'zmap-globe');
mkdirSync(shots, { recursive: true });
const browser = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(existsSync);
const server = await createServer({ server: { port: 5198 }, logLevel: 'error' });
await server.listen();
const origin = `http://127.0.0.1:${server.config.server.port}`;
const chrome = spawn(browser, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(tmpdir(), 'zmap-globe-profile')}`, '--window-size=1320,900', 'about:blank']);
const port = await new Promise((done) => chrome.stderr.on('data', (d) => { const m = /127\.0\.0\.1:(\d+)/.exec(d); if (m) done(m[1]); }));
const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const waiting = new Map(), requests = [];
const send = (method, params = {}, sessionId) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params, sessionId })); });
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) return waiting.get(m.id)?.(m.result);
  if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
  if (m.method === 'Target.attachedToTarget') { // [cheesecake] workers fetch the tiles, watch them too
    void send('Network.enable', {}, m.params.sessionId);
    void send('Runtime.runIfWaitingForDebugger', {}, m.params.sessionId);
  }
  if (m.method === 'Runtime.exceptionThrown') console.log('exception:', m.params.exceptionDetails.exception?.description);
};
const value = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, expression) => { for (let i = 0; i < 150; i++) { if (await value(expression)) return true; await sleep(100); } console.log('TIMEOUT', what); return false; };
const shot = async (name) => { const path = join(shots, `${name}.png`); writeFileSync(path, Buffer.from((await send('Page.captureScreenshot', { clip: { x: 0, y: 0, width: 1280, height: 720, scale: 1 } })).data, 'base64')); console.log('shot', path); };
const wheel = async (dy, x = 640, y = 360) => { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy }); await sleep(40); };
const key = async (k) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, text: k }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k }); };
const GEO = "!!document.querySelector('.zmap.geo')";
const click = (label) => value(`[...document.querySelectorAll('.zglobe button')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)}).click()`);
const external = () => requests.filter((u) => /^https?:/.test(u) && !u.startsWith(origin));
const heavy = () => requests.filter((u) => /maplibre|world-atlas|countries-50m|\/globe\/index/.test(u)).length;
const pin = () => value("(()=>{const r=document.querySelector('.zglobe-pin[aria-label^=\"lab\"]').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()");
const scale = () => value('dev.map.view.get().scale');
const report = (k, v) => console.log(k, JSON.stringify(v));

await send('Runtime.enable');
await send('Network.enable');
await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
await send('Page.navigate', { url: `${origin}/src/map/dev/globe.html` });
await until('map', "window.dev && !document.querySelector('.zmap-status').textContent && dev.map.view.get().scale < 20");
await sleep(500);
await shot('1-robot');
report('globeCodeBeforeZoomOut', heavy());

while (!(await value(GEO)) && (await scale()) > 2.001) await wheel(120);
await sleep(400);
const originAt = await value('dev.map.toScreen(0,0)');
await wheel(1); // [cheesecake] one tiny step past the limit hands over
await until('handover', GEO);
await sleep(600);
const pinAt = await pin();
report('handover', { metricScale: await scale(), originOnMetric: originAt.map(Math.round), pinOnGlobe: pinAt.map(Math.round) });
await shot('2-street-offline');
for (let i = 0; i < 17; i++) await wheel(120);
await sleep(1200);
await shot('3-country');
for (let i = 0; i < 12; i++) await wheel(150);
await sleep(1500);
await shot('4-globe');
report('externalBeforeStreets', external());
report('pins', await value("[...document.querySelectorAll('.zglobe-pin')].map(p=>p.getAttribute('aria-label'))"));
report('notPlaced', await value("document.querySelector('.zglobe-note').textContent"));

// [cheesecake] extension hook: custom layer renders, empty space picks, pins outrank it
const press = async (x, y) => { for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); await sleep(300); };
await press(200, 600);
report('hook', await value('dev.hook'));
const yardPin = await value("(()=>{const r=document.querySelector('.zglobe-pin[aria-label^=\"yard\"]').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()");
await press(...yardPin);
report('picksAfterPinClick', await value('dev.hook.picks'));
await until('yard', `!(${GEO})`);
await value('dev.map.fit()');
await value("dev.map.frame.set('lab'); 0");
await sleep(600);
while (!(await value(GEO))) await wheel(150);
for (let i = 0; i < 25; i++) await wheel(150);
await sleep(800);

// [cheesecake] site click flies down to its map
await value("document.querySelector('.zglobe-pin[aria-label^=\"lab\"]').click()");
report('siteClickReturnsToMetric', await until('fly down', `!(${GEO})`));
await sleep(600);
report('afterSiteScale', Math.round(await scale()));

// [cheesecake] wheel back and forth around the threshold must not flicker
while (!(await value(GEO))) await wheel(120);
let flips = 0, was = true;
for (let i = 0; i < 12; i++) { await wheel(i % 2 ? 40 : -40); const now = await value(GEO); if (now !== was) flips++; was = now; }
report('flipsAtThreshold', flips);
let steps = 0;
while ((await value(GEO)) && steps++ < 40) await wheel(-60);
report('wheelInReturns', { backToMetric: !(await value(GEO)), scale: +(await scale()).toFixed(2), steps });

await sleep(600);
const before = await value('dev.glDraws.n');
await sleep(2000);
report('glDrawsWhileMetric2s', (await value('dev.glDraws.n')) - before);

// [cheesecake] streets on
while (!(await value(GEO))) await wheel(120);
await click('Streets');
await sleep(6000);
report('externalHosts', [...new Set(external().map((u) => new URL(u).host))]);
await shot('5-street-tiles');
await value('dev.map.fit()');
report('fitReturns', await until('fit', `!(${GEO})`));
await sleep(600);
await shot('6-back');

// [cheesecake] flyToRobot and "Back to robots" from globe level; reduced motion cuts
while (!(await value(GEO))) await wheel(120);
for (let i = 0; i < 20; i++) await wheel(150);
report('flyToRobot', await value("dev.map.flyToRobot('a1')"));
await until('flyToRobot', `!(${GEO})`);
report('afterFlyToRobot', await value('(({x,y})=>[x,y])(dev.map.view.get())'));
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
while (!(await value(GEO))) await wheel(300);
report('reducedTransition', await value("getComputedStyle(document.querySelector('.zglobe')).transitionDuration"));
await click('Back to robots');
report('reducedCutAtOnce', !(await value(GEO)));
await send('Emulation.setEmulatedMedia', { features: [] });

// [cheesecake] two-finger pinch crosses the hand-over in one gesture
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
await value('dev.map.flyTo(0,0,4)');
await sleep(600);
const touch = (type, gap) => send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 640 - gap, y: 360, id: 1 }, { x: 640 + gap, y: 360, id: 2 }] });
await touch('touchStart', 400);
for (let gap = 380; gap >= 40; gap -= 20) { await touch('touchMove', gap); await sleep(60); }
await touch('touchEnd', 0);
await sleep(500);
report('pinchOutReachesGlobe', await value(GEO));
await value('dev.map.fit()');
await until('0', `!(${GEO})`);

// [cheesecake] failures never blank the screen
await value("dev.toasts.length=0; dev.settings.set('map.streetsUrl','http://127.0.0.1:9/none'); 0");
await send('Page.navigate', { url: 'about:blank' });
await send('Page.navigate', { url: `${origin}/src/map/dev/globe.html` });
await until('map', "window.dev && !document.querySelector('.zmap-status').textContent && dev.map.view.get().scale < 20");
await value("dev.settings.set('map.streets',true); dev.settings.set('map.streetsUrl','http://127.0.0.1:9/none'); 0");
while (!(await value(GEO))) await wheel(300);
await sleep(2000);
report('badTiles', { stillGeo: await value(GEO), toasts: await value('dev.toasts') });
await value("document.querySelector('.zglobe-map canvas').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext(); 0");
await sleep(800);
report('contextLost', { geo: await value(GEO), globeRemoved: await value("!document.querySelector('.zglobe')"), toast: await value('dev.toasts.at(-1)') });
await value("HTMLCanvasElement.prototype.getContext = ((real) => function (type, o) { return type === 'webgl2' ? null : real.call(this, type, o); })(HTMLCanvasElement.prototype.getContext); dev.toasts.length = 0; 0");
await sleep(10500); // [cheesecake] past the retry throttle
for (let i = 0; i < 12; i++) await wheel(300);
await sleep(500);
report('noWebgl', { geo: await value(GEO), toasts: await value('dev.toasts') });
await shot('7-no-webgl');

ws.close();
chrome.kill();
await server.close();
process.exit();
