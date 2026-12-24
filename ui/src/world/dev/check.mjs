// [cheesecake] run from ui/ with a router on ws 10000 and a world service: node src/world/dev/check.mjs <shot dir> [real|measure]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const [shots = join(tmpdir(), 'zworld'), mode = 'real'] = process.argv.slice(2);
mkdirSync(shots, { recursive: true });
const server = await createServer({ server: { port: 5197 }, logLevel: 'error' });
await server.listen();
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'zworld-'))}`, '--window-size=1320,900', 'about:blank']);
const port = await new Promise((done) => chrome.stderr.on('data', (d) => { const m = /127\.0\.0\.1:(\d+)/.exec(d); if (m) done(m[1]); }));
const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const waiting = new Map(), requests = [], sockets = [], frames = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) return waiting.get(m.id)?.(m.result);
  if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
  if (m.method === 'Network.webSocketCreated') sockets.push(m.params.url);
  if (m.method === 'Network.webSocketFrameSent') frames.push(Date.now());
  if (m.method === 'Runtime.exceptionThrown') console.log('exception:', m.params.exceptionDetails.exception?.description);
  if (m.method === 'Runtime.consoleAPICalled' && ['warning', 'error'].includes(m.params.type)) console.log('console:', m.params.args.map((a) => a.value ?? a.description).join(' '));
};
const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const value = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, expression, ms = 30000) => { const t = Date.now(); while (!(await value(expression))) { if (Date.now() - t > ms) { console.log('TIMEOUT', what); return false; } await sleep(200); } return true; };
const shot = async (name) => { const path = join(shots, `${name}.png`); writeFileSync(path, Buffer.from((await send('Page.captureScreenshot', { clip: { x: 0, y: 0, width: 1280, height: 720, scale: 1 } })).data, 'base64')); console.log('shot', path); };
const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' || type === 'mouseWheel' ? 'none' : 'left', clickCount: 1, ...extra });
const press = async (x, y) => { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await sleep(500); };
const wheel = async (dy, x = 640, y = 360) => { await mouse('mouseWheel', x, y, { deltaX: 0, deltaY: dy }); await sleep(60); };
const report = (k, v) => console.log(k, JSON.stringify(v));
const world = () => ({ chunk: requests.filter((u) => /\/src\/world\/|zenoh/.test(u)).length, sockets: sockets.filter((u) => u.includes(':10000')).length });
const rows = () => value("Object.fromEntries([...document.querySelectorAll('.zworld-panel label')].map(l=>[l.querySelector('span').textContent,l.querySelector('small').textContent]))");
const toggle = async (...labels) => value(`for (const l of document.querySelectorAll('.zworld-panel label')) if (${JSON.stringify(labels)}.includes(l.querySelector('span').textContent)) l.querySelector('input').click()`);
const GEO = "!!document.querySelector('.zmap.geo')";

await send('Runtime.enable');
await send('Network.enable');
await send('Page.navigate', { url: `http://127.0.0.1:${server.config.server.port}/src/map/dev/globe.html?router=ws/127.0.0.1:10000&${process.argv[4] ?? ""}` });
await until('map', "window.dev && !document.querySelector('.zmap-status').textContent && dev.map.view.get().scale < 20");
while (!(await value(GEO))) await wheel(150);
await sleep(300);
await press(100, 600); // [cheesecake] stops the idle turn, so the globe stays on the lab
await sleep(600);
for (let i = 0; i < 30; i++) await wheel(150);
await sleep(3000);
report('worldOff', world()); // [cheesecake] globe open, World never touched: all zeros
const openPanel = async () => { await value("document.querySelector('.zglobe button[aria-label=World]').click()"); await until('panel', "document.querySelector('.zworld-panel') && !document.querySelector('.zworld-panel').hidden"); await sleep(2000); };

const search = async (q) => { await value(`{const s=document.querySelector('.zworld-panel input[type=search]');s.value=${JSON.stringify(q)};s.dispatchEvent(new Event('input'))}`); await sleep(400); return value("[...document.querySelectorAll('.zworld-panel li button')].map(b=>b.textContent)"); };
const choose = () => value("document.querySelector('.zworld-panel li button')?.click()");
const card = () => value("document.querySelector('.zworld-card').hidden ? null : document.querySelector('.zworld-card').innerText");

// [cheesecake] main-thread script per frame and frame rate over a few seconds
const measure = async (name, ms = 4000) => {
  report(name, await value(`new Promise((done)=>{const gaps=[];let last=performance.now();const t0=last;let long=0;const po=new PerformanceObserver((l)=>{for(const e of l.getEntries())long=Math.max(long,e.duration)});po.observe({entryTypes:['longtask']});const f=(t)=>{gaps.push(t-last);last=t;if(t-t0<${ms})requestAnimationFrame(f);else{po.disconnect();gaps.sort((a,b)=>a-b);done({fps:Math.round(gaps.length/((t-t0)/1000)),p95Gap:+gaps[Math.floor(gaps.length*.95)].toFixed(1),maxGap:+gaps.at(-1).toFixed(1),longestTask:long})}};requestAnimationFrame(f)})`));
  await send('Performance.enable');
  const read = async () => Object.fromEntries((await send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const a = await read(); await sleep(3000); const b = await read();
  report(`${name}Cpu`, { scriptMsPerSecond: +(((b.ScriptDuration - a.ScriptDuration) / 3) * 1000).toFixed(1), taskMsPerSecond: +(((b.TaskDuration - a.TaskDuration) / 3) * 1000).toFixed(1) });
};

await (await import(`./${mode}.mjs`)).run({ value, sleep, until, shot, press, wheel, mouse, report, rows, toggle, search, choose, card, measure, world, openPanel, frames, requests, GEO });
ws.close();
chrome.kill();
await server.close();
process.exit();
