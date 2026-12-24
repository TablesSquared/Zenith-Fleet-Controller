// [cheesecake] built-in video panel
import type { Panel } from '../api';
import { Player } from './player';
import { parseFrame } from './stream';
import './video.css';

export const videoPanel: Panel = {
  id: 'video', title: 'Video', slot: 'center', scope: 'robot', order: 10, requires: ['video'],
  mount(el, api) {
    const root = document.createElement('div');
    root.className = 'zvideo';
    const picker = document.createElement('select');
    picker.setAttribute('aria-label', 'Camera');
    const stats = document.createElement('span');
    const full = document.createElement('button');
    full.type = 'button';
    full.textContent = 'Full view';
    const bar = document.createElement('div');
    bar.className = 'zvideo-bar';
    bar.append(picker, stats, full);
    const stage = document.createElement('div');
    stage.className = 'zvideo-stage';
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-label', 'Camera video');
    const lost = document.createElement('div');
    lost.className = 'zvideo-lost';
    lost.textContent = 'no signal';
    stage.append(canvas, lost);
    root.append(bar, stage);
    el.append(root);

    let robot = '', camera = '', onScreen = false;
    let player: Player | null = null, off: (() => void) | null = null;
    const setting = () => `video.camera.${robot}`;

    function stop() {
      off?.();
      player?.close();
      off = player = null;
    }
    // [cheesecake] subscribe only while the panel can be seen
    function sync() {
      const tab = api.tabs.active.get();
      const info = api.robots.get().get(tab)?.info;
      const cameras = info?.cameras ?? [];
      const saved = api.settings.get(`video.camera.${tab}`, '');
      const next = (cameras.find((c) => c.id === saved) ?? cameras[0])?.id ?? '';
      const ids = cameras.map((c) => c.id).join();
      if (picker.dataset.ids !== `${tab}/${ids}`) {
        picker.dataset.ids = `${tab}/${ids}`;
        picker.replaceChildren(...cameras.map((c) => new Option(c.name || c.id, c.id)));
      }
      picker.value = next;
      picker.hidden = cameras.length < 2;
      const visible = onScreen && !document.hidden && !!next;
      if (tab === robot && next === camera && visible === !!off) return;
      const changed = tab !== robot || next !== camera;
      stop();
      robot = tab; camera = next;
      if (changed) canvas.width = canvas.width; // [cheesecake] never show another camera's last picture
      if (!visible) return;
      let asked = false;
      const id = robot, cam = camera;
      player = new Player(canvas, () => {
        if (asked) return;
        asked = true;
        void api.call(id, 'video_codec', { camera: cam, codec: 'jpeg' }).then((r) => {
          if (!r.ok) api.toast('error', `video: ${r.error}`);
        });
      });
      const mine = player;
      off = api.subscribe(`video/${cam}`, id, (data) => {
        const frame = parseFrame(data);
        if (frame) mine.push(frame);
      });
    }

    function status() {
      const now = performance.now();
      const live = !!player && player.drawnAt > 0 && now - player.drawnAt < 1000;
      lost.hidden = live;
      const offset = api.robots.get().get(robot)?.clockOffset;
      // [cheesecake] clockOffset assumed robot clock minus PC clock
      const latency = live && offset != null ? Date.now() / 1000 + offset - player!.captureT : null;
      stats.textContent = live
        ? `${player!.fps} fps · ${latency === null ? 'latency unknown' : `~${Math.max(0, Math.round(latency * 1000))} ms (est.)`} · ${canvas.width}×${canvas.height}`
        : '';
    }

    picker.addEventListener('change', () => { api.settings.set(setting(), picker.value); sync(); });
    const fullView = () => void (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen());
    full.addEventListener('click', fullView);
    stage.addEventListener('dblclick', fullView);
    const seen = new IntersectionObserver((entries) => { onScreen = entries[entries.length - 1].isIntersecting; sync(); });
    seen.observe(root);
    document.addEventListener('visibilitychange', sync);
    const offs = [api.tabs.active.subscribe(sync), api.robots.subscribe(sync)];
    const timer = setInterval(status, 250);
    sync();
    status();
    return () => {
      offs.forEach((f) => f());
      seen.disconnect();
      document.removeEventListener('visibilitychange', sync);
      clearInterval(timer);
      stop();
      root.remove();
    };
  },
};
