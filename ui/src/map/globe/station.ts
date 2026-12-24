// [cheesecake] the station starts and stops the World service; the Vite dev server has no such endpoint
export type WorldState = 'disabled' | 'missing' | 'off' | 'on';
const STATES: unknown[] = ['disabled', 'missing', 'off', 'on'];

export async function worldState(): Promise<WorldState | null> {
  try {
    const res = await fetch('/station.json', { cache: 'no-store', signal: AbortSignal.timeout(3000) });
    const world: unknown = res.ok ? (await res.json()).world : null;
    return STATES.includes(world) ? (world as WorldState) : null;
  } catch { return null; }
}

export async function setWorld(on: boolean): Promise<boolean> {
  try {
    const res = await fetch('/world', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }), signal: AbortSignal.timeout(10000) });
    return res.ok;
  } catch { return false; }
}
