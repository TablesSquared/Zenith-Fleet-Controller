// [cheesecake] what this keyboard and pad call their inputs
import type { App } from './app';
import { inputName, padFamily, type PadFamily } from './bindings';
import { useLive } from './hooks';
import { store } from './store';

export const layout = store<ReadonlyMap<string, string> | null>(null);
type Keyboard = { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> };
(globalThis.navigator as { keyboard?: Keyboard } | undefined)?.keyboard?.getLayoutMap?.().then((m) => layout.set(m)).catch(() => {});

export const currentFamily = (): PadFamily => padFamily([...(navigator.getGamepads?.() ?? [])].find((p) => p)?.id ?? '');

// [cheesecake] text of the first key bound to an action
export function useKeyName(app: App, action: string): string {
  return useLive(() => {
    const b = app.controls.bindings.get()[action]?.find((x) => x.type === 'key');
    return b ? inputName(b, layout.get()) : 'no key';
  }, [app.controls.bindings, layout]);
}
