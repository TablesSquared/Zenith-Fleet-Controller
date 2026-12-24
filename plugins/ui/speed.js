// [cheesecake] example drop-in panel: live speed of the robot in the open tab
export default (api) => {
  api.definePanel({
    id: 'speed',
    title: 'Speed',
    slot: 'right',
    scope: 'robot',
    order: 50,
    mount(el) {
      const out = document.createElement('p');
      out.className = 'pad';
      el.append(out);
      const draw = () => {
        const v = api.robots.get().get(api.tabs.active.get())?.state?.vel;
        out.textContent = v ? `Speed ${Math.hypot(v.vx, v.vy).toFixed(2)} m/s` : 'Speed unknown'; // [cheesecake] textContent, never innerHTML
      };
      draw();
      const offs = [api.robots.subscribe(draw), api.tabs.active.subscribe(draw)];
      return () => offs.forEach((off) => off());
    },
  });
};
