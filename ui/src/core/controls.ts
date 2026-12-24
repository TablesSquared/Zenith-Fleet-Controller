// [cheesecake] saved profiles, switches and guide state
import type { Command, Readable } from '../api';
import {
  ACTIONS, commandActions, defaultControls, effective, readControls,
  type Action, type Bindings, type Controls, type Profile, type Switches,
} from './bindings';
import { settings } from './settings';
import { store } from './store';

export type GuideMode = 'collapsed' | 'open' | 'hidden';

export function createControls(commands: Readable<readonly Command[]>, toast: (level: 'warn', text: string) => void) {
  const actions = (): Action[] => [...ACTIONS, ...commandActions(commands.get())];
  const loaded = readControls(settings.get<unknown>('controls', undefined), actions());
  if (loaded === null) toast('warn', 'Saved controls were unreadable. Using the defaults.');
  const controls = store<Controls>(loaded ?? defaultControls());

  const sw = settings.get<Partial<Switches>>('switches', {});
  const switches = store<Switches>({ keys: sw?.keys !== false, pad: sw?.pad !== false, stick: sw?.stick !== false });
  const mode = settings.get<string>('guide', 'collapsed');
  const guide = store<GuideMode>(mode === 'open' || mode === 'hidden' ? mode : 'collapsed');

  const profile = (): Profile => controls.get().profiles[controls.get().active];
  const bindings = store<Bindings>(effective(profile(), actions()));
  const update = () => bindings.set(effective(profile(), actions()));
  controls.subscribe((c) => { settings.set('controls', c); update(); });
  commands.subscribe(update);
  switches.subscribe((s) => settings.set('switches', s));
  guide.subscribe((g) => settings.set('guide', g));

  return { actions, controls, switches, guide, bindings, profile };
}
export type ControlsStore = ReturnType<typeof createControls>;
