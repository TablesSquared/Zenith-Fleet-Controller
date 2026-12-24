// [cheesecake] one place per run against the real service; LAYERS, IN (wheel steps), NAME and FOLLOW from the environment
export async function run({ value, sleep, shot, wheel, report, rows, toggle, search, choose, card, openPanel }) {
  const names = process.env.LAYERS.split(',');
  await openPanel();
  await toggle(...names);
  for (let i = 0; i < Number(process.env.IN ?? 0); i++) await wheel(-150);
  for (let i = 0; i < 12; i++) {
    await sleep(5000);
    const now = await rows();
    report('rows', Object.fromEntries(names.map((n) => [n, now[n]])));
    if (names.every((n) => Number(now[n]) > 0)) break;
  }
  if (process.env.FOLLOW) {
    for (const q of process.env.FOLLOW.split(',')) if ((await search(q)).length) break;
    await choose();
    await sleep(2500);
    await value("[...document.querySelectorAll('.zworld-card button')].find(b=>b.textContent==='Follow')?.click()");
    await search('');
    await sleep(45000);
    report('card', await card());
  }
  report('credit', await value("document.querySelector('.zworld-credit summary')?.textContent"));
  report('labels', await value("[...document.querySelectorAll('.zworld-labels span')].map(s=>s.textContent)"));
  report('labelOverlaps', await value("(()=>{const r=[...document.querySelectorAll('.zworld-labels span')].map(s=>s.getBoundingClientRect());return r.flatMap((a,i)=>r.slice(i+1).filter(b=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom)).length})()"));
  await shot(process.env.NAME);
}
