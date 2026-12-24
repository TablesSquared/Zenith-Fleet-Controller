import type { Action, Column, Command, MapLayer, Panel, StatusRule } from '../api';
import { store } from './store';

function list<T extends { id: string }>(kind: string) {
  const s = store<readonly T[]>([]);
  return {
    ...s,
    add(item: T) {
      if (!item || typeof item.id !== 'string') throw new Error(`${kind}: missing id`);
      if (s.get().some((x) => x.id === item.id)) throw new Error(`${kind} "${item.id}" is already defined`);
      s.set([...s.get(), item]);
    },
  };
}

export const createRegistry = () => ({
  panels: list<Panel>('panel'),
  layers: list<MapLayer>('map layer'),
  commands: list<Command>('command'),
  columns: list<Column>('column'),
  statuses: list<StatusRule>('status'),
  actions: list<Action>('action'),
});
export type Registry = ReturnType<typeof createRegistry>;
