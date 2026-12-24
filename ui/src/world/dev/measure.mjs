// [cheesecake] against fake.py: 5000 aircraft and 11000 satellites
export async function run({ value, sleep, shot, mouse, report, rows, toggle, measure, world, openPanel, frames }) {
  const idle = async (name) => { const before = frames.length; await sleep(5000); report(name, { ...world(), framesSentIn5s: frames.length - before }); };
  await idle('worldOffIdle');
  await measure('offIdle', 2000);
  await openPanel();
  await toggle('Aircraft', 'Starlink');
  await sleep(14000);
  report('rows', await rows());
  await measure('onIdle');
  await value("document.querySelector('.zglobe button[aria-label=World]').click()");
  await shot('globe-load');
  // [cheesecake] drag back and forth: every frame redraws all 16000
  let on = true;
  const drag = (async () => {
    await mouse('mouseMoved', 500, 400); await mouse('mousePressed', 500, 400);
    for (let i = 0; on; i++) { await mouse('mouseMoved', 500 + 150 * Math.sin(i / 20), 400, { button: 'left', buttons: 1 }); await sleep(8); }
    await mouse('mouseReleased', 500, 400);
  })();
  await measure('drag');
  on = false;
  await drag;
  report('hoverPickMs', await value(`new Promise((done)=>{const c=document.querySelector('.zglobe-map canvas');const po=[];let n=0;const real=requestAnimationFrame;window.requestAnimationFrame=(f)=>real((t)=>{const a=performance.now();f(t);po.push(performance.now()-a)});const step=()=>{const r=c.getBoundingClientRect();c.dispatchEvent(new MouseEvent('mousemove',{clientX:r.left+600+(n%40),clientY:r.top+300,bubbles:true}));if(++n<60)real(step);else{window.requestAnimationFrame=real;po.sort((a,b)=>a-b);done({p50:+po[po.length>>1].toFixed(1),max:+po.at(-1).toFixed(1)})}};real(step)})`));
  // [cheesecake] picking still finds things: 16000 markers, so most spots are within 9 px of one
  let hits = 0;
  for (let i = 0; i < 20; i++) { await mouse('mouseMoved', 500 + i * 12, 300); await sleep(60); hits += await value("document.querySelector('.zglobe-map canvas').style.cursor==='pointer'?1:0"); }
  report('hoverHits', hits);
}
